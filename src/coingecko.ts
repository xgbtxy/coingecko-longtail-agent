import type { DataSource, OhlcvCandle, Pool, TokenIntel, TradeForensics } from "./types.js";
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
  endpoint?: string;
}

export const VALID_MEGAFILTER_SORTS = [
  "h6_trending",
  "h1_trending",
  "h24_trending",
  "m5_trending",
  "h24_volume_usd_desc",
  "h24_tx_count_desc",
  "pool_created_at_desc",
  "reserve_in_usd_desc",
  "h24_price_change_percentage_desc",
  "h24_price_change_percentage_asc",
] as const;

export type MegafilterSort = (typeof VALID_MEGAFILTER_SORTS)[number];

const VALID_MEGAFILTER_SORT_SET = new Set<string>(VALID_MEGAFILTER_SORTS);

export function isValidMegafilterSort(v: string): v is MegafilterSort {
  return VALID_MEGAFILTER_SORT_SET.has(v);
}

export interface MegafilterOpts {
  minReserveUsd?: number;
  minVolume24hUsd?: number;
  sort?: string;
  limit?: number;
  page?: number;
}

export interface AuxResult<T> {
  data: T | null;
  dataSource: DataSource;
  endpoint: string;
  fetchedAt?: string;
}

const MAX_CACHE_ENTRIES = 256;

function setBounded<V>(map: Map<string, { exp: number; data: V }>, key: string, data: V, ttlMs: number): void {
  const now = Date.now();
  if (map.has(key)) map.delete(key);
  for (const [k, entry] of map.entries()) {
    if (entry.exp <= now) map.delete(k);
  }
  while (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, { exp: now + ttlMs, data });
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
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const isFallbackStatus = (s: number): boolean => s === 401 || s === 403 || s === 429 || s >= 500;
const KEY_PLAN_ERR_RE = /api[_\s-]?key|pro-api|demo|10002|10010|10011|plan|unauthorized|forbidden/i;

async function isKeyOrPlan400(res: Response, hasKey: boolean): Promise<boolean> {
  if (!hasKey || res.status !== 400) return false;
  try {
    const txt = await res.text();
    return KEY_PLAN_ERR_RE.test(txt);
  } catch {
    return false;
  }
}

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

export function normalizeHoneypot(raw: unknown): "yes" | "no" | "unknown" {
  if (raw === true) return "yes";
  if (raw === false) return "no";
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "yes" || v === "true") return "yes";
    if (v === "no" || v === "false") return "no";
  }
  return "unknown";
}

export function parseTokenIntel(mint: string, json: any): TokenIntel | null {
  const a = json?.data?.attributes;
  if (!a || typeof a !== "object" || Array.isArray(a)) return null;
  const websites = Array.isArray(a.websites)
    ? a.websites.filter((w: unknown): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  const categories = Array.isArray(a.categories)
    ? a.categories.filter((c: unknown): c is string => typeof c === "string" && c.trim().length > 0)
    : [];
  const lp = a.launchpad_details && typeof a.launchpad_details === "object" && !Array.isArray(a.launchpad_details)
    ? {
        completed: Boolean(a.launchpad_details.completed),
        graduationPct: numOrNull(a.launchpad_details.graduation_percentage),
        migratedPool: strOrNull(a.launchpad_details.migrated_destination_pool_address),
      }
    : null;
  const dist = a.holders?.distribution_percentage;
  return {
    mint: strOrNull(a.address) ?? mint,
    name: strOrNull(a.name),
    symbol: strOrNull(a.symbol),
    coingeckoCoinId: strOrNull(a.coingecko_coin_id),
    gtScore: numOrNull(a.gt_score),
    gtVerified: Boolean(a.gt_verified),
    isHoneypot: normalizeHoneypot(a.is_honeypot),
    developerAddress: strOrNull(a.developer_address),
    developerHoldingPct: numOrNull(a.developer_holding_percentage),
    holdersCount: numOrNull(a.holders?.count),
    holdersTop10Pct: numOrNull(dist?.top_10),
    holdersRestPct: numOrNull(dist?.rest),
    websites,
    twitterHandle: strOrNull(a.twitter_handle),
    telegramHandle: strOrNull(a.telegram_handle),
    discordUrl: strOrNull(a.discord_url),
    categories,
    launchpad: lp,
  };
}

export function parseOhlcvCandles(json: any): OhlcvCandle[] {
  const rawList = json?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(rawList)) return [];
  const byTs = new Map<number, OhlcvCandle>();
  for (const row of rawList) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const rawVals = row.slice(0, 6);
    if (rawVals.some((v) => typeof v === "boolean")) continue;
    const timestamp = numOrNull(rawVals[0]);
    const open = numOrNull(rawVals[1]);
    const high = numOrNull(rawVals[2]);
    const low = numOrNull(rawVals[3]);
    const close = numOrNull(rawVals[4]);
    const volumeUsd = numOrNull(rawVals[5]);
    if (
      timestamp === null || timestamp <= 0
      || open === null || open < 0
      || high === null || high < 0
      || low === null || low < 0
      || close === null || close < 0
      || volumeUsd === null
    ) continue;
    byTs.set(timestamp, { timestamp, open, high, low, close, volumeUsd: Math.max(0, volumeUsd) });
  }
  return [...byTs.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function parseTradeForensics(json: any): TradeForensics | null {
  const rows = json?.data;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const tradeRows = rows.filter((r: any) => {
    const k = typeof r?.attributes?.kind === "string" ? r.attributes.kind.toLowerCase() : "";
    return Boolean(r?.attributes && (k === "buy" || k === "sell"));
  });
  if (tradeRows.length === 0) return null;

  const wallets = new Map<string, { buys: number; sells: number; vol: number }>();
  let buyCount = 0;
  let sellCount = 0;
  let buyVolumeUsd = 0;
  let sellVolumeUsd = 0;
  let anomalousTrades = 0;
  let sampleTxHash: string | null = null;

  for (const r of tradeRows) {
    const a = r.attributes;
    const kind = String(a.kind ?? "").toLowerCase();
    if (kind !== "buy" && kind !== "sell") continue;
    const vol = Math.max(0, num(a.volume_in_usd));
    const addr = strOrNull(a.tx_from_address);
    if (!sampleTxHash && typeof a.tx_hash === "string" && a.tx_hash) sampleTxHash = a.tx_hash;
    if (a.is_anomalous === true) anomalousTrades++;
    if (kind === "buy") {
      buyCount++;
      buyVolumeUsd += vol;
    } else {
      sellCount++;
      sellVolumeUsd += vol;
    }
    if (addr) {
      const w = wallets.get(addr) ?? { buys: 0, sells: 0, vol: 0 };
      if (kind === "buy") w.buys++;
      else w.sells++;
      w.vol += vol;
      wallets.set(addr, w);
    }
  }

  let pingPongWallets = 0;
  let pingPongVol = 0;
  let topWalletAddress: string | null = null;
  let topWalletVol = 0;
  for (const [addr, w] of wallets.entries()) {
    if (w.buys > 0 && w.sells > 0) {
      pingPongWallets++;
      pingPongVol += w.vol;
    }
    if (w.vol > topWalletVol) {
      topWalletVol = w.vol;
      topWalletAddress = addr;
    }
  }
  const totalVol = buyVolumeUsd + sellVolumeUsd;
  const topWalletVolumeSharePct = totalVol > 0 && topWalletAddress
    ? Math.round((topWalletVol / totalVol) * 10000) / 100
    : null;
  const pingPongVolumeSharePct = totalVol > 0
    ? Math.round((pingPongVol / totalVol) * 10000) / 100
    : null;
  const netFlowRatio = totalVol > 0
    ? Math.round((Math.abs(buyVolumeUsd - sellVolumeUsd) / totalVol) * 10000) / 10000
    : null;

  return {
    sampledTrades: tradeRows.length,
    uniqueWallets: wallets.size,
    buyCount,
    sellCount,
    buyVolumeUsd: Math.round(buyVolumeUsd * 100) / 100,
    sellVolumeUsd: Math.round(sellVolumeUsd * 100) / 100,
    netOrderFlowUsd: Math.round((buyVolumeUsd - sellVolumeUsd) * 100) / 100,
    pingPongWallets,
    pingPongVolumeSharePct,
    netFlowRatio,
    topWalletAddress,
    topWalletVolumeSharePct,
    anomalousTrades,
    sampleTxHash,
  };
}

export class CoinGeckoClient {
  private f: FetchFn;
  private base: string;
  private isPro: boolean;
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
  private auxCache = new Map<string, { exp: number; data: { payload: any; dataSource: DataSource; fetchedAt?: string } }>();
  private headers: Record<string, string> = { accept: "application/json" };

  constructor(cfg: CGConfig = {}) {
    this.f = cfg.fetchFn ?? ((i, n) => fetch(i, n));
    const pro = cfg.plan === "pro";
    this.isPro = pro;
    this.hasKey = Boolean(cfg.apiKey);
    this.customBase = Boolean(cfg.baseUrl);
    this.ttlMs = cfg.cacheTtlMs ?? 0;
    this.useEdgeCache = cfg.edgeCache ?? (this.ttlMs > 0 && !cfg.fetchFn);
    this.dexFallback = cfg.dexFallback ?? !this.customBase;
    this.defaultSource = cfg.defaultDataSource ?? (pro ? "coingecko-pro" : "coingecko-onchain");
    this.cacheNamespace = `${pro ? "pro" : "demo"}-${this.hasKey ? "keyed" : "keyless"}`;
    this.timeoutMs = cfg.timeoutMs ?? (cfg.fetchFn ? 0 : 8000);
    this.base = cfg.baseUrl ?? (pro ? "https://pro-api.coingecko.com/api/v3/onchain" : "https://api.coingecko.com/api/v3/onchain");
    if (!cfg.baseUrl) this.headers["user-agent"] = "coingecko-longtail-agent/0.5.1";
    if (cfg.apiKey) this.headers[pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = cfg.apiKey;
    this.dex = new DexScreenerClient({ fetchFn: this.f, timeoutMs: this.timeoutMs || 8000 });
  }

  private edgeKey(key: string): string {
    return `https://cache.coingecko-longtail-agent.internal/v0.5.1/${encodeURIComponent(this.cacheNamespace)}/${encodeURIComponent(key)}`;
  }

  private async readCache(key: string): Promise<PoolsResult | null> {
    if (this.ttlMs <= 0) return null;
    const hit = this.cache.get(key);
    if (hit) {
      if (hit.exp > Date.now()) return hit.data;
      this.cache.delete(key);
    }
    if (this.useEdgeCache) {
      const edge = getEdgeCache();
      if (edge) {
        try {
          const cached = await edge.match(this.edgeKey(key));
          if (cached && cached.ok) {
            const parsed = (await cached.json()) as PoolsResult;
            if (parsed && Array.isArray(parsed.pools) && typeof parsed.dataSource === "string") {
              setBounded(this.cache, key, parsed, this.ttlMs);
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
    setBounded(this.cache, key, data, this.ttlMs);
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

  private async fetchAuxJson(path: string): Promise<{ payload: any; dataSource: DataSource; fetchedAt?: string } | null> {
    const cacheKey = `aux:${path}`;
    if (this.ttlMs > 0) {
      const hit = this.auxCache.get(cacheKey);
      if (hit) {
        if (hit.exp > Date.now()) return hit.data;
        this.auxCache.delete(cacheKey);
      }
      if (this.useEdgeCache) {
        const edge = getEdgeCache();
        if (edge) {
          try {
            const cached = await edge.match(this.edgeKey(cacheKey));
            if (cached && cached.ok) {
              const parsed = (await cached.json()) as { payload: any; dataSource: DataSource; fetchedAt?: string };
              if (parsed && typeof parsed.dataSource === "string") {
                setBounded(this.auxCache, cacheKey, parsed, this.ttlMs);
                return parsed;
              }
            }
          } catch { /* ignore */ }
        }
      }
    }

    const saveAux = async (payload: any, dataSource: DataSource) => {
      const entry = { payload, dataSource, fetchedAt: new Date().toISOString() };
      if (this.ttlMs > 0) {
        setBounded(this.auxCache, cacheKey, entry, this.ttlMs);
        if (this.useEdgeCache) {
          const edge = getEdgeCache();
          if (edge) {
            try {
              const maxAge = Math.max(1, Math.round(this.ttlMs / 1000));
              await edge.put(
                this.edgeKey(cacheKey),
                new Response(JSON.stringify(entry), {
                  status: 200,
                  headers: { "content-type": "application/json", "cache-control": `public, max-age=${maxAge}` },
                }),
              );
            } catch { /* ignore */ }
          }
        }
      }
      return entry;
    };

    let status: number | null = null;
    let planMismatch400 = false;
    try {
      const res = await this.fetchWithTimeout(this.base + path, { headers: this.headers });
      if (res.ok) return await saveAux(await res.json(), this.defaultSource);
      status = res.status;
      if (status === 404) return null;
      planMismatch400 = await isKeyOrPlan400(res, this.hasKey);
    } catch {
      status = null;
    }

    if (!this.customBase && (status === null || isFallbackStatus(status) || planMismatch400)) {
      try {
        const fb = await this.fetchWithTimeout("https://api.geckoterminal.com/api/v2" + path, {
          headers: { accept: "application/json" },
        });
        if (fb.ok) return await saveAux(await fb.json(), "geckoterminal-v2");
      } catch { /* graceful degradation */ }
    }
    return null;
  }

  async tokenInfoMeta(mint: string): Promise<AuxResult<TokenIntel>> {
    const endpoint = `/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
    const res = await this.fetchAuxJson(endpoint);
    if (!res) return { data: null, dataSource: this.defaultSource, endpoint };
    return { data: parseTokenIntel(mint, res.payload), dataSource: res.dataSource, endpoint, fetchedAt: res.fetchedAt };
  }

  async poolOhlcvMeta(poolAddress: string, limit = 12): Promise<AuxResult<OhlcvCandle[]>> {
    const safeLimit = Math.min(48, Math.max(2, Math.trunc(limit)));
    const endpoint = `/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/hour?limit=${safeLimit}`;
    const res = await this.fetchAuxJson(endpoint);
    if (!res) return { data: null, dataSource: this.defaultSource, endpoint };
    const candles = parseOhlcvCandles(res.payload);
    return { data: candles.length ? candles : null, dataSource: res.dataSource, endpoint, fetchedAt: res.fetchedAt };
  }

  async poolTradesMeta(poolAddress: string): Promise<AuxResult<TradeForensics>> {
    const endpoint = `/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades`;
    const res = await this.fetchAuxJson(endpoint);
    if (!res) return { data: null, dataSource: this.defaultSource, endpoint };
    return { data: parseTradeForensics(res.payload), dataSource: res.dataSource, endpoint, fetchedAt: res.fetchedAt };
  }

  private async fetchPools(
    path: string,
    dexAction?: () => Promise<Pool[]>,
  ): Promise<PoolsResult> {
    const cached = await this.readCache(path);
    if (cached) return cached;

    let cgStatus: number | null = null;
    let cgPlanMismatch = false;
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
      cgPlanMismatch = await isKeyOrPlan400(res, this.hasKey);
      cgError = `CoinGecko HTTP ${res.status}`;
    } catch (e) {
      cgError = `CoinGecko network error (${e instanceof Error ? e.message : String(e)})`;
    }

    const shouldFallback = cgStatus === null || isFallbackStatus(cgStatus) || cgPlanMismatch;
    if (!shouldFallback) {
      throw new Error(`${cgError} for ${path.split("?")[0]}`);
    }

    let gtDetail = "";
    if (!this.customBase) {
      try {
        const fb = await this.fetchWithTimeout("https://api.geckoterminal.com/api/v2" + path, {
          headers: { accept: "application/json" },
        });
        if (fb.ok) {
          return await this.writeCache(path, {
            pools: this.pools(await fb.json()),
            dataSource: "geckoterminal-v2",
            ...(this.hasKey
              ? { fallbackNotice: `${cgError}; served live CoinGecko Onchain pools via public GeckoTerminal v2 fallback` }
              : {}),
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

  /**
   * CoinGecko Analyst Pro exclusive `/onchain/pools/megafilter` multi-criteria Solana screening.
   * On non-Pro plans, offline fixtures, or transient Pro errors, gracefully falls back to
   * merging `trending_pools` + `new_pools` with identical reserve/volume/sort filtering.
   */
  async megafilterSolanaPools(opts: MegafilterOpts = {}): Promise<PoolsResult & { endpoint: string }> {
    const sort = opts.sort && opts.sort.trim() ? opts.sort.trim() : "h6_trending";
    if (!isValidMegafilterSort(sort)) {
      throw new Error(`Invalid megafilter sort "${sort}" (allowed: ${VALID_MEGAFILTER_SORTS.join(", ")})`);
    }
    const minRes = opts.minReserveUsd !== undefined && Number.isFinite(opts.minReserveUsd) && opts.minReserveUsd > 0
      ? opts.minReserveUsd
      : undefined;
    const minVol = opts.minVolume24hUsd !== undefined && Number.isFinite(opts.minVolume24hUsd) && opts.minVolume24hUsd > 0
      ? opts.minVolume24hUsd
      : undefined;
    const limit = opts.limit !== undefined && Number.isFinite(opts.limit)
      ? Math.min(50, Math.max(1, Math.trunc(opts.limit)))
      : undefined;
    const page = opts.page !== undefined && Number.isFinite(opts.page) && opts.page > 1
      ? Math.trunc(opts.page)
      : undefined;

    const qs = [
      "networks=solana",
      "include=base_token,quote_token,dex",
      `sort=${encodeURIComponent(sort)}`,
      ...(minRes !== undefined ? [`reserve_in_usd_min=${minRes}`] : []),
      ...(minVol !== undefined ? [`h24_volume_usd_min=${minVol}`] : []),
      ...(page !== undefined ? [`page=${page}`] : []),
    ].join("&");
    const path = `/pools/megafilter?${qs}`;
    const fullEndpoint = `/onchain${path}`;

    const filterAndSlice = (pools: Pool[]): Pool[] => {
      let rows = pools.filter((p) => {
        if (minRes !== undefined && p.liquidityUsd < minRes) return false;
        if (minVol !== undefined && p.volume24hUsd < minVol) return false;
        return true;
      });
      if (sort === "h24_volume_usd_desc") {
        rows = [...rows].sort((a, b) => b.volume24hUsd - a.volume24hUsd);
      } else if (sort === "reserve_in_usd_desc") {
        rows = [...rows].sort((a, b) => b.liquidityUsd - a.liquidityUsd);
      } else if (sort === "h24_tx_count_desc") {
        rows = [...rows].sort((a, b) => (b.buys24h + b.sells24h) - (a.buys24h + a.sells24h));
      } else if (sort === "pool_created_at_desc") {
        rows = [...rows].sort((a, b) => Date.parse(b.createdAt ?? "0") - Date.parse(a.createdAt ?? "0"));
      } else if (sort === "h24_price_change_percentage_desc") {
        rows = [...rows].sort((a, b) => b.priceChange24hPct - a.priceChange24hPct);
      } else if (sort === "h24_price_change_percentage_asc") {
        rows = [...rows].sort((a, b) => a.priceChange24hPct - b.priceChange24hPct);
      }
      return limit !== undefined ? rows.slice(0, limit) : rows;
    };

    let proFallbackErr = "";
    if (this.isPro) {
      const cached = await this.readCache(path);
      if (cached) {
        return { ...cached, pools: filterAndSlice(cached.pools), endpoint: fullEndpoint };
      }
      let status: number | null = null;
      let planMismatch400 = false;
      try {
        const res = await this.fetchWithTimeout(this.base + path, { headers: this.headers });
        if (res.ok) {
          const saved = await this.writeCache(path, {
            pools: this.pools(await res.json()),
            dataSource: this.defaultSource,
          });
          return { ...saved, pools: filterAndSlice(saved.pools), endpoint: fullEndpoint };
        }
        status = res.status;
        planMismatch400 = await isKeyOrPlan400(res, this.hasKey);
        proFallbackErr = `CoinGecko Pro megafilter HTTP ${res.status}`;
      } catch (e) {
        proFallbackErr = `CoinGecko Pro megafilter network error (${e instanceof Error ? e.message : String(e)})`;
      }
      if (status !== null && status !== 404 && !isFallbackStatus(status) && !planMismatch400) {
        throw new Error(`${proFallbackErr} for /pools/megafilter`);
      }
    }

    const [trendingRes, freshRes] = await Promise.allSettled([
      this.trendingPoolsMeta(),
      this.newPoolsMeta(page ?? 1),
    ]);
    if (trendingRes.status === "rejected" && freshRes.status === "rejected") {
      throw trendingRes.reason;
    }
    const okList: PoolsResult[] = [];
    if (trendingRes.status === "fulfilled") okList.push(trendingRes.value);
    if (freshRes.status === "fulfilled") okList.push(freshRes.value);

    const uniq = new Map<string, Pool>();
    for (const r of okList) {
      for (const p of r.pools) {
        if (!uniq.has(p.address)) uniq.set(p.address, p);
      }
    }
    const upstreamFb = okList.find((r) => Boolean(r.fallbackNotice));
    const dataSource: DataSource = upstreamFb?.dataSource ?? okList[0]?.dataSource ?? this.defaultSource;
    const fallbackNotice = upstreamFb?.fallbackNotice
      ?? (proFallbackErr
        ? `${proFallbackErr}; fell back to trending_pools + new_pools with local megafilter thresholds`
        : this.defaultSource === "offline-fixture"
          ? undefined
          : "CoinGecko /onchain/pools/megafilter requires Analyst Pro plan; filtered public trending_pools + new_pools");

    return {
      pools: filterAndSlice([...uniq.values()]),
      dataSource,
      endpoint: this.isPro && !proFallbackErr ? fullEndpoint : "/networks/solana/trending_pools+/new_pools",
      ...(fallbackNotice ? { fallbackNotice } : {}),
    };
  }

  newPools(page = 1): Promise<Pool[]> { return this.newPoolsMeta(page).then((r) => r.pools); }
  trendingPools(): Promise<Pool[]> { return this.trendingPoolsMeta().then((r) => r.pools); }
  tokenPools(mint: string): Promise<Pool[]> { return this.tokenPoolsMeta(mint).then((r) => r.pools); }
  search(query: string): Promise<Pool[]> { return this.searchMeta(query).then((r) => r.pools); }
}
