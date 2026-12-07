import type { MintInfo } from "./types.js";
import type { FetchFn } from "./coingecko.js";

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Syntactic check of a Solana address (base58, 32-44 chars). */
export function isSolanaAddress(s: string): boolean { return B58.test(s); }

/* eslint-disable @typescript-eslint/no-explicit-any */
export class SolanaRpc {
  private f: FetchFn;
  private timeoutMs: number;
  constructor(private url = "https://api.mainnet-beta.solana.com", fetchFn?: FetchFn, timeoutMs?: number) {
    this.f = fetchFn ?? ((i, n) => fetch(i, n));
    this.timeoutMs = timeoutMs ?? (fetchFn ? 0 : 6000);
  }
  private async call(method: string, params: unknown[]): Promise<any> {
    const ctl = this.timeoutMs ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), this.timeoutMs) : null;
    try {
      const res = await this.f(this.url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        ...(ctl ? { signal: ctl.signal } : {}),
      });
      if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
      const j: any = await res.json();
      if (j.error) throw new Error(`Solana RPC error: ${j.error.message}`);
      return j.result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async getMintInfo(mint: string): Promise<MintInfo> {
    const empty: MintInfo = { mint, exists: false, decimals: null, supply: null, mintAuthority: null, freezeAuthority: null, top1Pct: null, top10Pct: null };
    const acc = await this.call("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
    const info = acc?.value?.data?.parsed?.info;
    if (!info || acc.value.data.parsed.type !== "mint") return empty;
    const out: MintInfo = {
      mint, exists: true, decimals: info.decimals ?? null, supply: info.supply ?? null,
      mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null,
      top1Pct: null, top10Pct: null,
    };
    try {
      const big = await this.call("getTokenLargestAccounts", [mint]);
      const amts: number[] = (big?.value ?? []).map((v: any) => Number(v.amount));
      const total = Number(info.supply);
      if (amts.length && total > 0) {
        out.top1Pct = (amts[0] / total) * 100;
        out.top10Pct = (amts.slice(0, 10).reduce((a, b) => a + b, 0) / total) * 100;
      }
    } catch { /* holder concentration is best-effort */ }
    return out;
  }
}
