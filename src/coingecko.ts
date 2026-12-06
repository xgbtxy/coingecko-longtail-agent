import type { Pool } from "./types.js";

export type FetchFn = typeof fetch;
export interface CGConfig { apiKey?: string; plan?: "demo" | "pro"; fetchFn?: FetchFn; baseUrl?: string; cacheTtlMs?: number }

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = (v: unknown): number | null => { if (v === null || v === undefined || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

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
  private cache = new Map<string, { exp: number; data: any }>();
  private headers: Record<string, string> = { accept: "application/json" };
  constructor(cfg: CGConfig = {}) {
    this.f = cfg.fetchFn ?? ((i, n) => fetch(i, n));
    const pro = cfg.plan === "pro";
    this.hasKey = Boolean(cfg.apiKey);
    this.customBase = Boolean(cfg.baseUrl);
    this.ttlMs = cfg.cacheTtlMs ?? 0;
    this.base = cfg.baseUrl ?? (pro ? "https://pro-api.coingecko.com/api/v3/onchain" : "https://api.coingecko.com/api/v3/onchain");
    if (!cfg.baseUrl) this.headers["user-agent"] = "coingecko-longtail-agent/0.3.0";
    if (cfg.apiKey) this.headers[pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = cfg.apiKey;
  }
  private async get(path: string): Promise<any> {
    if (this.ttlMs > 0) {
      const hit = this.cache.get(path);
      if (hit && hit.exp > Date.now()) return hit.data;
    }
    const save = (data: any) => {
      if (this.ttlMs > 0) this.cache.set(path, { exp: Date.now() + this.ttlMs, data });
      return data;
    };
    const res = await this.f(this.base + path, { headers: this.headers });
    if ((res.status === 401 || res.status === 403 || res.status === 429) && !this.hasKey && !this.customBase) {
      const fb = await this.f("https://api.geckoterminal.com/api/v2" + path, {
        headers: { accept: "application/json" },
      });
      if (fb.ok) return save(await fb.json());
      throw new Error(`CoinGecko HTTP ${res.status} (fallback HTTP ${fb.status}) for ${path.split("?")[0]}`);
    }
    if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status} for ${path.split("?")[0]}`);
    return save(await res.json());
  }
  private pools(json: any): Pool[] {
    return ((json?.data ?? []) as any[]).map(parsePool).filter((p): p is Pool => p !== null);
  }
  newPools(page = 1) { return this.get(`/networks/solana/new_pools?page=${page}`).then((j) => this.pools(j)); }
  trendingPools() { return this.get(`/networks/solana/trending_pools`).then((j) => this.pools(j)); }
  tokenPools(mint: string) {
    return this.get(`/networks/solana/tokens/${encodeURIComponent(mint)}/pools?sort=h24_volume_usd_desc`).then((j) => this.pools(j));
  }
  search(query: string) {
    return this.get(`/search/pools?query=${encodeURIComponent(query)}&network=solana`).then((j) => this.pools(j));
  }
}
