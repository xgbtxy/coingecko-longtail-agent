import { SOLANA_USDC_MINT, type ExitLiquidity, type ExitProbe, type RiskFlag } from "./types.js";
import type { FetchFn } from "./coingecko.js";

export const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
export const SELL_SIZES_USD = [500, 2500, 10000] as const;
export const SLIPPAGE_FLAG_PCT = 15;
export const SPL_U64_MAX = 18_446_744_073_709_551_615n;

export interface JupiterOpts { baseUrl?: string; fetchFn?: FetchFn; timeoutMs?: number; sizesUsd?: readonly number[] }

export interface SwapQuoteProbe extends ExitProbe {
  inAmountRaw: string | null;
  outAmountRaw: string | null;
  tokenAmountSold: number | null;
  execPriceUsd: number | null;
  endpoint: string;
}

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

  /** Quote a single USD notional swap from `mint` into Solana USDC (read-only, never throws). */
  async quoteSwapToUsdc(mint: string, decimals: number, priceUsd: number, sellUsd: number): Promise<SwapQuoteProbe> {
    const defaultEndpoint = `/swap/v1/quote?inputMint=${encodeURIComponent(mint)}&outputMint=${SOLANA_USDC_MINT}`;
    const base: SwapQuoteProbe = {
      sellUsd,
      route: false,
      outUsd: null,
      slippagePct: null,
      priceImpactPct: null,
      error: null,
      inAmountRaw: null,
      outAmountRaw: null,
      tokenAmountSold: null,
      execPriceUsd: null,
      endpoint: defaultEndpoint,
    };
    if (!Number.isFinite(priceUsd) || !(priceUsd > 0) || !Number.isFinite(sellUsd) || !(sellUsd > 0)) {
      return { ...base, error: "no spot price" };
    }
    const dec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 6;
    const scale = 10 ** dec;
    const oneUnitUsd = priceUsd / scale;
    const rawFloat = (sellUsd / priceUsd) * scale;
    if (!Number.isFinite(rawFloat) || rawFloat < 0 || rawFloat > Number(SPL_U64_MAX)) {
      return { ...base, error: "invalid swap amount" };
    }
    const rawAmount = oneUnitUsd <= 0.01 && rawFloat >= 1 ? Math.ceil(rawFloat) : Math.floor(rawFloat);
    if (rawAmount < 1) {
      return { ...base, error: "swap size below 1 base token unit" };
    }
    let amount: bigint;
    try {
      amount = BigInt(rawAmount);
    } catch {
      return { ...base, error: "invalid swap amount" };
    }
    if (amount > SPL_U64_MAX) {
      return { ...base, error: "invalid swap amount" };
    }
    const inAmountRaw = amount.toString();
    const tokenAmountSold = Number(amount) / scale;
    const query = `inputMint=${encodeURIComponent(mint)}&outputMint=${SOLANA_USDC_MINT}&amount=${inAmountRaw}&slippageBps=50`;
    const url = `${this.baseUrl}?${query}`;
    const endpoint = `/swap/v1/quote?${query}`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.f(url, { signal: ctl.signal, headers: { accept: "application/json" } });
      if (!res.ok) {
        let errDetail = "";
        try {
          const errJson = (await res.json()) as { errorCode?: string; error?: string; message?: string };
          if (typeof errJson?.errorCode === "string" && errJson.errorCode) errDetail = errJson.errorCode;
          else if (typeof errJson?.error === "string" && errJson.error) errDetail = errJson.error;
          else if (typeof errJson?.message === "string" && errJson.message) errDetail = errJson.message;
        } catch {
          if (res.status === 400) errDetail = "non-json error";
        }
        return {
          ...base,
          inAmountRaw,
          tokenAmountSold,
          endpoint,
          error: errDetail ? `HTTP ${res.status} (${errDetail})` : `HTTP ${res.status}`,
        };
      }
      const j = (await res.json()) as { outAmount?: string; priceImpactPct?: string; error?: string };
      if (!j.outAmount) return { ...base, inAmountRaw, tokenAmountSold, endpoint, error: j.error ?? "no route" };
      const outUsd = Number(j.outAmount) / 1e6;
      if (!Number.isFinite(outUsd) || outUsd < 0) {
        return { ...base, inAmountRaw, tokenAmountSold, endpoint, error: "invalid quote amount" };
      }
      const expectedOutUsd = tokenAmountSold > 0 ? tokenAmountSold * priceUsd : sellUsd;
      const slippagePct = expectedOutUsd > 0 ? Math.max(0, (1 - outUsd / expectedOutUsd) * 100) : 0;
      const pi = j.priceImpactPct !== undefined ? Number(j.priceImpactPct) * 100 : null;
      const execPriceUsd = tokenAmountSold > 0 ? outUsd / tokenAmountSold : null;
      return {
        ...base,
        route: true,
        outUsd,
        slippagePct,
        priceImpactPct: pi !== null && Number.isFinite(pi) ? pi : null,
        inAmountRaw,
        outAmountRaw: String(j.outAmount),
        tokenAmountSold,
        execPriceUsd: execPriceUsd !== null && Number.isFinite(execPriceUsd) ? execPriceUsd : null,
        endpoint,
      };
    } catch (e) {
      return { ...base, inAmountRaw, tokenAmountSold, endpoint, error: e instanceof Error ? e.message : String(e) };
    } finally { clearTimeout(t); }
  }

  private async probe(mint: string, decimals: number, priceUsd: number, sellUsd: number): Promise<ExitProbe> {
    const q = await this.quoteSwapToUsdc(mint, decimals, priceUsd, sellUsd);
    const actualSellUsd = q.tokenAmountSold !== null ? q.tokenAmountSold * priceUsd : null;
    return {
      sellUsd: q.sellUsd,
      route: q.route,
      outUsd: q.outUsd,
      slippagePct: q.slippagePct,
      priceImpactPct: q.priceImpactPct,
      error: q.error,
      ...(actualSellUsd !== null && Number.isFinite(actualSellUsd) ? { actualSellUsd } : {}),
    };
  }

  /** Never throws: failures yield a probe with `error` and route=false. */
  async simulateExit(mint: string, decimals: number, priceUsd: number, paperLiquidityUsd?: number | null): Promise<ExitLiquidity> {
    const probes = await Promise.all(this.sizes.map((s) => this.probe(mint, decimals, priceUsd, s)));
    return summarizeExit(probes, paperLiquidityUsd);
  }
}

function isNoRouteError(err: string | null): boolean {
  if (!err) return false;
  if (/COULD_NOT_FIND_ANY_ROUTE|ROUTE_NOT_FOUND|TOKEN_NOT_TRADABLE|\bno route\b/i.test(err)) return true;
  return err === "HTTP 400";
}

export function summarizeExit(probes: ExitProbe[], paperLiquidityUsd?: number | null): ExitLiquidity {
  const routed = probes.filter((p) => p.route);
  const worst = routed.reduce((m, p) => Math.max(m, p.slippagePct ?? 0), 0);
  const allNoRoute = probes.length > 0 && probes.every((p) => !p.route && isNoRouteError(p.error));
  const status: ExitLiquidity["status"] = routed.length > 0
    ? worst > SLIPPAGE_FLAG_PCT ? "illiquid" : "ok"
    : allNoRoute ? "no_route" : "unavailable";
  const maxSafeExitUsd = status === "unavailable"
    ? null
    : routed
        .filter((p) => (p.slippagePct ?? 100) <= SLIPPAGE_FLAG_PCT)
        .reduce((m, p) => {
          const verifiedUsd =
            p.actualSellUsd !== undefined && p.actualSellUsd !== null
              ? Math.min(p.sellUsd, p.actualSellUsd)
              : p.sellUsd;
          return Math.max(m, verifiedUsd);
        }, 0);

  let impliedRealLiquidityUsd: number | null = null;
  let paperVsRealRatio: number | null = null;
  if (status === "no_route") {
    impliedRealLiquidityUsd = 0;
  } else if (routed.length > 0) {
    const deepest = [...routed].sort((a, b) => b.sellUsd - a.sellUsd)[0];
    const slipFrac = (deepest.slippagePct ?? 0) / 100;
    if (slipFrac > 0.0001 && (deepest.outUsd ?? 0) > 0) {
      impliedRealLiquidityUsd = Math.round((2 * deepest.outUsd!) / slipFrac);
    } else if ((deepest.outUsd ?? 0) > 0) {
      impliedRealLiquidityUsd = Math.round(Math.max(paperLiquidityUsd ?? 0, deepest.sellUsd * 200));
    }
    if (paperLiquidityUsd != null && paperLiquidityUsd > 0 && impliedRealLiquidityUsd != null && impliedRealLiquidityUsd > 0) {
      paperVsRealRatio = Math.round((paperLiquidityUsd / impliedRealLiquidityUsd) * 100) / 100;
    }
  }

  return {
    source: "Jupiter quote API (read-only)",
    status,
    worstSlippagePct: routed.length ? worst : null,
    maxSafeExitUsd,
    impliedRealLiquidityUsd,
    paperVsRealRatio,
    probes,
  };
}

/** Risk flag derived from exit liquidity, or null when exit looks healthy / unknown. */
export function exitFlag(x: ExitLiquidity | null | undefined): RiskFlag | null {
  if (!x || x.status === "unavailable" || x.status === "ok") return null;
  if (x.status === "no_route") return { code: "NO_EXIT_ROUTE", severity: "high", message: "No Jupiter route to sell into USDC - liquidity may be paper-only or the token is untradeable", points: 20 };
  const firstBroken = x.probes.find((p) => p.route && (p.slippagePct ?? 0) > SLIPPAGE_FLAG_PCT);
  const ratioNote = x.paperVsRealRatio != null && x.paperVsRealRatio >= 2 ? ` (paper/real depth ${x.paperVsRealRatio.toFixed(1)}x)` : "";
  return {
    code: "EXIT_SLIPPAGE",
    severity: "high",
    message: `Simulated $${firstBroken?.sellUsd ?? ""} sell loses ${(firstBroken?.slippagePct ?? x.worstSlippagePct)?.toFixed(1)}% to slippage (worst ${x.worstSlippagePct?.toFixed(1)}% > ${SLIPPAGE_FLAG_PCT}%, max safe exit $${x.maxSafeExitUsd ?? 0})${ratioNote} - real exit liquidity is thinner than reported`,
    points: 15,
  };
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
