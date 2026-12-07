import type { DataSource, Pool } from "./types.js";
import { CANONICAL_SOLANA_MINTS, DexScreenerClient } from "./dexscreener.js";

export type FetchFn = typeof fetch;
export interface CGConfig {
  apiKey?: string;
  plan?: "demo" | "pro";
  fetchFn?: FetchFn;
  baseUrl?: string;
  cacheTtlMs?: number;
  edgeCache?: boolean;
  dexFallback?: boolean;
  defaultDataSource?: DataSource;
  timeoutMs?: number;
}

export interface PoolsResult {
  pools: Pool[];
  dataSource: DataSource;
  fallbackNotice?: string;
}

interface EdgeCacheLike {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
}

function getEdgeCache(): EdgeCacheLike | null {
  const g = globalThis as unknown as { caches?: { default?: EdgeCacheLike } };
  const c = g.caches?.default;
  return c && typeof c.match === "function" && typeof c.put === "function" ? c : null;
}

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = (v: unknown): number | null => { if (v === null || v === undefined || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const isFallbackStatus = (s: number): boolean => s === 401 || s === 403 || s === 429 || s >= 500;

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parsePool(item: any): Pool | null {
  const a = item?.attributes;
  if (!a) return null;
  const baseId: string = item?.relationships?.base_token?.data?.id ?? "";
  const mint = baseId.startsWith("solana_") ? baseId.slice(7) : baseId;
  if (!mint) return null;
  return {
    address: String(a.address ?? ""),
    name: String(a.name ?? "?"),
    mint,
    priceUsd: num(a.base_token_price_usd),
    fdvUsd: numOrNull(a.fdv_usd),
    marketCapUsd: numOrNull(a.market_cap_usd),
    liquidityUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    buys24h: num(a.transactions?.h24?.buys),
    sells24h: num(a.transactions?.h24?.sells),
    buyers24h: num(a.transactions?.h24?.buyers),
    sellers24h: num(a.transactions?.h24?.sellers),
    priceChange24hPct: num(a.price_change_percentage?.h24),
    priceChange1hPct: num(a.price_change_percentage?.h1),
    createdAt: a.pool_created_at ?? null,
  };
}

export class CoinGeckoClient {
  private f: FetchFn;
  private base: string;
  private hasKey: boolean;
  private customBase: boolean;
  private ttlMs: number;
  private useEdgeCache: boolean;
  private dexFallback: boolean;
  private defaultSource: DataSource;
  private cacheNamespace: string;
  private timeoutMs: number;
  private dex: DexScreenerClient;
  private cache = new Map<string, { exp: number; data: PoolsResult }>();
  private headers: Record<string, string> = { accept: "application/json" };

  constructor(cfg: CGConfig = {}) {
    this.f = cfg.fetchFn ?? ((i, n) => fetch(i, n));
    const pro = cfg.plan === "pro";
    this.hasKey = Boolean(cfg.apiKey);
    this.customBase = Boolean(cfg.baseUrl);
    this.ttlMs = cfg.cacheTtlMs ?? 0;
    this.useEdgeCache = cfg.edgeCache ?? (this.ttlMs > 0 && !cfg.fetchFn);
    this.dexFallback = cfg.dexFallback ?? !this.customBase;
    this.defaultSource = cfg.defaultDataSource ?? (pro ? "coingecko-pro" : "coingecko-onchain");
    this.cacheNamespace = `${pro ? "pro" : "demo"}-${this.hasKey ? "keyed" : "keyless"}`;
    this.timeoutMs = cfg.timeoutMs ?? (cfg.fetchFn ? 0 : 8000);
    this.base = cfg.baseUrl ?? (pro ? "https://pro-api.coingecko.com/api/v3/onchain" : "https://api.coingecko.com/api/v3/onchain");
    if (!cfg.baseUrl) this.headers["user-agent"] = "coingecko-longtail-agent/0.3.2";
    if (cfg.apiKey) this.headers[pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = cfg.apiKey;
    this.dex = new DexScreenerClient({ fetchFn: this.f, timeoutMs: this.timeoutMs || 8000 });
  }

  private edgeKey(key: string): string {
    return `https://cache.coingecko-longtail-agent.internal/v0.3.2/${this.cacheNamespace}/${encodeURIComponent(key)}`;
  }

  private async readCache(key: string): Promise<PoolsResult | null> {
    if (this.ttlMs <= 0) return null;
    const hit = this.cache.get(key);
    if (hit && hit.exp > Date.now()) return hit.data;
    if (this.useEdgeCache) {
      const edge = getEdgeCache();
      if (edge) {
        try {
          const cached = await edge.match(this.edgeKey(key));
          if (cached && cached.ok) {
            const parsed = (await cached.json()) as PoolsResult;
            if (parsed && Array.isArray(parsed.pools) && typeof parsed.dataSource === "string") {
              this.cache.set(key, { exp: Date.now() + this.ttlMs, data: parsed });
              return parsed;
            }
          }
        } catch { /* ignore edge cache read failures */ }
      }
    }
    return null;
  }

  private async writeCache(key: string, data: PoolsResult): Promise<PoolsResult> {
    if (this.ttlMs <= 0) return data;
    this.cache.set(key, { exp: Date.now() + this.ttlMs, data });
    if (this.useEdgeCache) {
      const edge = getEdgeCache();
      if (edge) {
        try {
          const maxAge = Math.max(1, Math.round(this.ttlMs / 1000));
          await edge.put(
            this.edgeKey(key),
            new Response(JSON.stringify(data), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "cache-control": `public, max-age=${maxAge}`,
              },
            }),
          );
        } catch { /* ignore edge cache write failures */ }
      }
    }
    return data;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    if (!this.timeoutMs) return this.f(url, init);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      return await this.f(url, { ...init, signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private pools(json: any): Pool[] {
    return ((json?.data ?? []) as any[]).map(parsePool).filter((p): p is Pool => p !== null);
  }

  private async fetchPools(
    path: string,
    dexAction?: () => Promise<Pool[]>,
  ): Promise<PoolsResult> {
    const cached = await this.readCache(path);
    if (cached) return cached;

    let cgStatus: number | null = null;
    let cgError = "";
    try {
      const res = await this.fetchWithTimeout(this.base + path, { headers: this.headers });
      if (res.ok) {
        return await this.writeCache(path, {
          pools: this.pools(await res.json()),
          dataSource: this.defaultSource,
        });
      }
      cgStatus = res.status;
      cgError = `CoinGecko HTTP ${res.status}`;
    } catch (e) {
      cgError = `CoinGecko network error (${e instanceof Error ? e.message : String(e)})`;
    }

    const shouldFallback = cgStatus === null || isFallbackStatus(cgStatus);
    if (!shouldFallback) {
      throw new Error(`${cgError} for ${path.split("?")[0]}`);
    }

    let gtDetail = "";
    if (!this.hasKey && !this.customBase) {
      try {
        const fb = await this.fetchWithTimeout("https://api.geckoterminal.com/api/v2" + path, {
          headers: { accept: "application/json" },
        });
        if (fb.ok) {
          return await this.writeCache(path, {
            pools: this.pools(await fb.json()),
            dataSource: "geckoterminal-v2",
          });
        }
        gtDetail = `GeckoTerminal HTTP ${fb.status}`;
      } catch (e) {
        gtDetail = `GeckoTerminal error (${e instanceof Error ? e.message : String(e)})`;
      }
    }

    const upstreamSummary = gtDetail ? `${cgError}, ${gtDetail}` : cgError;

    if (this.dexFallback && dexAction) {
      try {
        const dexPools = await dexAction();
        return await this.writeCache(path, {
          pools: dexPools,
          dataSource: "dexscreener-solana-fallback",
          fallbackNotice: `CoinGecko/GeckoTerminal unavailable (${upstreamSummary}); served live Solana market data via DexScreener API + Jupiter Quote API`,
        });
      } catch (e) {
        const dexMsg = e instanceof Error ? e.message : String(e);
        throw new Error(`${cgError} (${gtDetail ? `${gtDetail}; ` : ""}${dexMsg}) for ${path.split("?")[0]}`);
      }
    }

    throw new Error(`${cgError}${gtDetail ? ` (fallback ${gtDetail})` : ""} for ${path.split("?")[0]}`);
  }

  newPoolsMeta(page = 1): Promise<PoolsResult> {
    return this.fetchPools(`/networks/solana/new_pools?page=${page}`, () => this.dex.discoverPools("new"));
  }
  trendingPoolsMeta(): Promise<PoolsResult> {
    return this.fetchPools(`/networks/solana/trending_pools`, () => this.dex.discoverPools("trending"));
  }
  tokenPoolsMeta(mint: string): Promise<PoolsResult> {
    return this.fetchPools(
      `/networks/solana/tokens/${encodeURIComponent(mint)}/pools?sort=h24_volume_usd_desc`,
      () => this.dex.tokenPools(mint),
    );
  }
  async searchMeta(query: string): Promise<PoolsResult> {
    const res = await this.fetchPools(
      `/search/pools?query=${encodeURIComponent(query)}&network=solana`,
      () => this.dex.search(query),
    );
    // Warm tokenPools cache when fallback resolved a canonical Solana mint to avoid duplicate upstream RTT
    if (res.dataSource === "dexscreener-solana-fallback" && res.pools.length > 0) {
      const canonical = CANONICAL_SOLANA_MINTS[query.trim().toLowerCase()];
      if (canonical && res.pools.every((p) => p.mint === canonical)) {
        const tokenPath = `/networks/solana/tokens/${encodeURIComponent(canonical)}/pools?sort=h24_volume_usd_desc`;
        await this.writeCache(tokenPath, res);
      }
    }
    return res;
  }

  newPools(page = 1): Promise<Pool[]> { return this.newPoolsMeta(page).then((r) => r.pools); }
  trendingPools(): Promise<Pool[]> { return this.trendingPoolsMeta().then((r) => r.pools); }
  tokenPools(mint: string): Promise<Pool[]> { return this.tokenPoolsMeta(mint).then((r) => r.pools); }
  search(query: string): Promise<Pool[]> { return this.searchMeta(query).then((r) => r.pools); }
}
