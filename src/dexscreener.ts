import type { Pool } from "./types.js";
import { isValidSolanaPubkey } from "./solana-tx.js";

export type DexFetchFn = typeof fetch;
export const DEXSCREENER_BASE = "https://api.dexscreener.com";

/** Canonical SPL mints for well-known Solana symbols to avoid spoofed clone pools during fallback symbol search. */
export const CANONICAL_SOLANA_MINTS: Record<string, string> = {
  sol: "So11111111111111111111111111111111111111112",
  wsol: "So11111111111111111111111111111111111111112",
  solana: "So11111111111111111111111111111111111111112",
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  usdt: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  bonk: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  jup: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  jupiter: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  wif: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  ray: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  orca: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
  jto: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
  pyth: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
  jitosol: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  msol: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  popcat: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
  bome: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82",
  render: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
  pengu: "2zMMhcVQEXDtdE4vsFS7S7D5oUodfJHE8vd1gnBouauv",
  fartcoin: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump",
  trump: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
  zec: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
  zcash: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
  weth: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  wbtc: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  cbbtc: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
};

/** Fallback SPL mint decimals when public Solana RPC is temporarily rate-limited. */
export const KNOWN_SOLANA_DECIMALS: Record<string, number> = {
  So11111111111111111111111111111111111111112: 9,
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6,
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5,
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6,
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6,
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": 6,
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: 6,
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: 9,
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: 6,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9,
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": 9,
  ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82: 6,
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: 8,
  "2zMMhcVQEXDtdE4vsFS7S7D5oUodfJHE8vd1gnBouauv": 6,
  "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump": 6,
  "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN": 6,
  A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: 8,
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": 8,
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": 8,
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 8,
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Parses a DexScreener pair object into a canonical Pool, strictly filtering for chainId === "solana". */
export function parseDexScreenerPair(pair: any): Pool | null {
  if (!pair || pair.chainId !== "solana") return null;
  const address = String(pair.pairAddress ?? "").trim();
  const mint = String(pair.baseToken?.address ?? "").trim();
  if (!address || !mint) return null;
  const baseSym = String(pair.baseToken?.symbol ?? pair.baseToken?.name ?? "?").trim() || "?";
  const quoteSym = String(pair.quoteToken?.symbol ?? "").trim();
  const name = quoteSym ? `${baseSym} / ${quoteSym}` : baseSym;
  const createdMs = typeof pair.pairCreatedAt === "number" && Number.isFinite(pair.pairCreatedAt)
    ? pair.pairCreatedAt
    : null;
  return {
    address,
    name,
    mint,
    priceUsd: num(pair.priceUsd),
    fdvUsd: numOrNull(pair.fdv),
    marketCapUsd: numOrNull(pair.marketCap),
    liquidityUsd: num(pair.liquidity?.usd),
    volume24hUsd: num(pair.volume?.h24),
    buys24h: num(pair.txns?.h24?.buys),
    sells24h: num(pair.txns?.h24?.sells),
    buyers24h: 0,
    sellers24h: 0,
    priceChange24hPct: num(pair.priceChange?.h24),
    priceChange1hPct: num(pair.priceChange?.h1),
    createdAt: createdMs !== null ? new Date(createdMs).toISOString() : null,
  };
}

function dedupePools(pools: Pool[]): Pool[] {
  const seen = new Map<string, Pool>();
  for (const p of pools) {
    if (!seen.has(p.address)) seen.set(p.address, p);
  }
  return [...seen.values()];
}

export interface DexScreenerConfig {
  fetchFn?: DexFetchFn;
  baseUrl?: string;
  timeoutMs?: number;
}

/** Keyless live Solana market data client backed by DexScreener public API. */
export class DexScreenerClient {
  private f: DexFetchFn;
  private base: string;
  private timeoutMs: number;

  constructor(cfg: DexScreenerConfig = {}) {
    this.f = cfg.fetchFn ?? ((i, n) => fetch(i, n));
    this.base = (cfg.baseUrl ?? DEXSCREENER_BASE).replace(/\/$/, "");
    this.timeoutMs = cfg.timeoutMs ?? 8000;
  }

  private async getJson(path: string): Promise<any> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.f(this.base + path, {
        signal: ctl.signal,
        headers: { accept: "application/json" },
      });
      if (!res.ok) throw new Error(`DexScreener HTTP ${res.status} for ${path.split("?")[0]}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  private extractPairs(json: any): any[] {
    if (Array.isArray(json)) return json;
    if (Array.isArray(json?.pairs)) return json.pairs;
    return [];
  }

  async tokenPools(mint: string): Promise<Pool[]> {
    const json = await this.getJson(`/latest/dex/tokens/${encodeURIComponent(mint)}`);
    const raw = this.extractPairs(json);
    const parsed = raw
      .filter((p) => p?.chainId === "solana" && p?.baseToken?.address === mint)
      .map(parseDexScreenerPair)
      .filter((p): p is Pool => p !== null);
    const priced = parsed.some((p) => p.priceUsd > 0) ? parsed.filter((p) => p.priceUsd > 0) : parsed;
    return dedupePools(priced).sort((a, b) => (b.liquidityUsd - a.liquidityUsd) || (b.volume24hUsd - a.volume24hUsd));
  }

  async search(query: string): Promise<Pool[]> {
    const clean = query.trim();
    const qLower = clean.toLowerCase();
    const canonical = CANONICAL_SOLANA_MINTS[qLower];
    if (canonical) {
      const pools = await this.tokenPools(canonical);
      if (pools.length) return pools;
    }
    const json = await this.getJson(`/latest/dex/search?q=${encodeURIComponent(clean)}`);
    const raw = this.extractPairs(json).filter((p) => p?.chainId === "solana");
    const scored: { pool: Pool; exact: boolean }[] = [];
    for (const item of raw) {
      const pool = parseDexScreenerPair(item);
      if (!pool || pool.priceUsd <= 0) continue;
      const sym = String(item.baseToken?.symbol ?? "").trim().toLowerCase();
      const name = String(item.baseToken?.name ?? "").trim().toLowerCase();
      const exact = (sym === qLower || name === qLower) && pool.volume24hUsd > 0;
      scored.push({ pool, exact });
    }
    scored.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      const volDiff = b.pool.volume24hUsd - a.pool.volume24hUsd;
      if (volDiff !== 0) return volDiff;
      return b.pool.liquidityUsd - a.pool.liquidityUsd;
    });
    return dedupePools(scored.map((s) => s.pool));
  }

  async discoverPools(kind: "new" | "trending"): Promise<Pool[]> {
    const primary = kind === "new" ? "/token-boosts/latest/v1" : "/token-boosts/top/v1";
    const secondary = kind === "new" ? "/token-profiles/latest/v1" : "/token-boosts/latest/v1";
    let items: any[] = [];
    let primaryErr: unknown;
    try {
      const j = await this.getJson(primary);
      if (Array.isArray(j)) items = j;
    } catch (e) {
      primaryErr = e;
    }
    let addrs = [...new Set(
      items
        .filter((x) => x?.chainId === "solana" && typeof x?.tokenAddress === "string")
        .map((x) => String(x.tokenAddress).trim())
        .filter(isValidSolanaPubkey),
    )].slice(0, 30);
    if (!addrs.length) {
      try {
        const j2 = await this.getJson(secondary);
        if (Array.isArray(j2)) {
          addrs = [...new Set(
            j2
              .filter((x) => x?.chainId === "solana" && typeof x?.tokenAddress === "string")
              .map((x) => String(x.tokenAddress).trim())
              .filter(isValidSolanaPubkey),
          )].slice(0, 30);
        }
      } catch (e2) {
        if (primaryErr) throw primaryErr;
        throw e2;
      }
    }
    if (!addrs.length) {
      if (primaryErr) throw primaryErr;
      return [];
    }
    const encodedAddrs = addrs.map((a) => encodeURIComponent(a)).join(",");
    const batchJson = await this.getJson("/tokens/v1/solana/" + encodedAddrs);
    const parsed = this.extractPairs(batchJson)
      .map(parseDexScreenerPair)
      .filter((p): p is Pool => p !== null && p.priceUsd > 0);
    return dedupePools(parsed);
  }
}
