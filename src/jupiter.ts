import { SOLANA_USDC_MINT, type ExitLiquidity, type ExitProbe, type RiskFlag } from "./types.js";
import type { FetchFn } from "./coingecko.js";

export const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
export const SELL_SIZES_USD = [500, 2500] as const;
export const SLIPPAGE_FLAG_PCT = 15;

export interface JupiterOpts { baseUrl?: string; fetchFn?: FetchFn; timeoutMs?: number; sizesUsd?: readonly number[] }

/** Read-only Jupiter quote client: simulates sells of a token into USDC. Never signs or sends transactions. */
export class JupiterClient {
  private baseUrl: string;
  private f: FetchFn;
  private timeoutMs: number;
  private sizes: readonly number[];
  constructor(o: JupiterOpts = {}) {
    this.baseUrl = o.baseUrl ?? JUPITER_QUOTE_URL;
    this.f = o.fetchFn ?? ((i, n) => fetch(i, n));
    this.timeoutMs = o.timeoutMs ?? 8000;
    this.sizes = o.sizesUsd ?? SELL_SIZES_USD;
  }

  private async probe(mint: string, decimals: number, priceUsd: number, sellUsd: number): Promise<ExitProbe> {
    const base: ExitProbe = { sellUsd, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: null };
    if (!(priceUsd > 0)) return { ...base, error: "no spot price" };
    const amount = BigInt(Math.max(1, Math.floor((sellUsd / priceUsd) * 10 ** decimals)));
    const url = `${this.baseUrl}?inputMint=${mint}&outputMint=${SOLANA_USDC_MINT}&amount=${amount}&slippageBps=50`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.f(url, { signal: ctl.signal, headers: { accept: "application/json" } });
      if (!res.ok) return { ...base, error: `HTTP ${res.status}` }; // 400/404 = no route
      const j = (await res.json()) as { outAmount?: string; priceImpactPct?: string; error?: string };
      if (!j.outAmount) return { ...base, error: j.error ?? "no route" };
      const outUsd = Number(j.outAmount) / 1e6;
      const slippagePct = Math.max(0, (1 - outUsd / sellUsd) * 100);
      const pi = j.priceImpactPct !== undefined ? Number(j.priceImpactPct) * 100 : null;
      return { ...base, route: true, outUsd, slippagePct, priceImpactPct: pi !== null && Number.isFinite(pi) ? pi : null };
    } catch (e) {
      return { ...base, error: e instanceof Error ? e.message : String(e) };
    } finally { clearTimeout(t); }
  }

  /** Never throws: failures yield a probe with `error` and route=false. */
  async simulateExit(mint: string, decimals: number, priceUsd: number): Promise<ExitLiquidity> {
    const probes = await Promise.all(this.sizes.map((s) => this.probe(mint, decimals, priceUsd, s)));
    return summarizeExit(probes);
  }
}

export function summarizeExit(probes: ExitProbe[]): ExitLiquidity {
  const routed = probes.filter((p) => p.route);
  const worst = routed.reduce((m, p) => Math.max(m, p.slippagePct ?? 0), 0);
  const allFailedNetwork = probes.length > 0 && probes.every((p) => !p.route && p.error !== null && !/^HTTP 4|no route|COULD_NOT/i.test(p.error));
  const status: ExitLiquidity["status"] = allFailedNetwork ? "unavailable" : routed.length === 0 ? "no_route" : worst > SLIPPAGE_FLAG_PCT ? "illiquid" : "ok";
  return { source: "Jupiter quote API (read-only)", status, worstSlippagePct: routed.length ? worst : null, probes };
}

/** Risk flag derived from exit liquidity, or null when exit looks healthy / unknown. */
export function exitFlag(x: ExitLiquidity | null | undefined): RiskFlag | null {
  if (!x || x.status === "unavailable" || x.status === "ok") return null;
  if (x.status === "no_route") return { code: "NO_EXIT_ROUTE", severity: "high", message: "No Jupiter route to sell into USDC - liquidity may be paper-only or the token is untradeable", points: 20 };
  const small = x.probes.find((p) => p.route && (p.slippagePct ?? 0) > SLIPPAGE_FLAG_PCT);
  return { code: "EXIT_SLIPPAGE", severity: "high", message: `Simulated $${small?.sellUsd ?? ""} sell loses ${x.worstSlippagePct?.toFixed(1)}% to slippage (>${SLIPPAGE_FLAG_PCT}%) - real exit liquidity is thinner than reported`, points: 15 };
}

/** Deterministic offline Jupiter quote emulator (constant-product per fixture mint). */
export function jupiterFixtureFetch(table: Record<string, { priceUsd: number; liquidityUsd: number }>): FetchFn {
  return async (input) => {
    const u = new URL(String(input));
    const mint = u.searchParams.get("inputMint") ?? "";
    const t = table[mint];
    const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    if (!t) return json({ error: "Could not find any route", errorCode: "COULD_NOT_FIND_ANY_ROUTE" }, 400);
    const sellUsd = (Number(u.searchParams.get("amount")) / 1e6) * t.priceUsd; // fixtures use 6 decimals
    const half = t.liquidityUsd / 2;
    const out = sellUsd * (half / (half + sellUsd));
    return json({ inAmount: u.searchParams.get("amount"), outAmount: String(Math.floor(out * 1e6)), priceImpactPct: String(1 - half / (half + sellUsd)) });
  };
}
