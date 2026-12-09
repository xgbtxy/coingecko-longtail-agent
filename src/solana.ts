import type { MintInfo } from "./types.js";
import type { FetchFn } from "./coingecko.js";
import { decodeSolanaPubkey, isValidSolanaPubkey } from "./solana-tx.js";

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const DEFAULT_SOLANA_RPC_ENDPOINTS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
] as const;

/** Syntactic check of a Solana address (base58, 32-44 chars). */
export function isSolanaAddress(s: string): boolean { return B58.test(s); }

function resolveEndpoints(urlOrUrls?: string | readonly string[]): string[] {
  if (Array.isArray(urlOrUrls)) {
    const clean = urlOrUrls.map((u) => u.trim()).filter(Boolean);
    return clean.length ? [...new Set(clean)] : [...DEFAULT_SOLANA_RPC_ENDPOINTS];
  }
  if (typeof urlOrUrls === "string" && urlOrUrls.trim()) {
    const trimmed = urlOrUrls.trim();
    if (trimmed === "https://api.mainnet-beta.solana.com") {
      return [...DEFAULT_SOLANA_RPC_ENDPOINTS];
    }
    return [trimmed];
  }
  return [...DEFAULT_SOLANA_RPC_ENDPOINTS];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export class SolanaRpc {
  private urls: string[];
  private f: FetchFn;
  private timeoutMs: number;
  constructor(urlOrUrls?: string | readonly string[], fetchFn?: FetchFn, timeoutMs?: number) {
    this.urls = resolveEndpoints(urlOrUrls);
    this.f = fetchFn ?? ((i, n) => fetch(i, n));
    this.timeoutMs = timeoutMs ?? (fetchFn ? 0 : 6000);
  }
  private async callEndpoint(
    endpoint: string,
    method: string,
    params: unknown[],
    overrideTimeoutMs?: number,
    externalSignal?: AbortSignal,
  ): Promise<any> {
    if (externalSignal?.aborted) throw new Error("Solana RPC aborted");
    const effTimeout = overrideTimeoutMs ?? this.timeoutMs;
    const ctl = effTimeout || externalSignal ? new AbortController() : null;
    const onAbort = () => ctl?.abort();
    if (externalSignal && ctl) externalSignal.addEventListener("abort", onAbort, { once: true });
    const timer = ctl && effTimeout ? setTimeout(() => ctl.abort(), effTimeout) : null;
    try {
      const res = await this.f(endpoint, {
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
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }
  }
  private async call(
    method: string,
    params: unknown[],
    overrideTimeoutMs?: number,
    externalSignal?: AbortSignal,
  ): Promise<any> {
    let lastErr: unknown;
    for (const endpoint of this.urls) {
      if (externalSignal?.aborted) break;
      try {
        return await this.callEndpoint(endpoint, method, params, overrideTimeoutMs, externalSignal);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "Solana RPC failed"));
  }
  private async fetchLargestAccountsBestEffort(mint: string, signal?: AbortSignal): Promise<number[] | null> {
    try {
      // In live mode (timeoutMs > 0), skip non-32-byte keys immediately and cap best-effort holder scan timeout
      if (this.timeoutMs > 0 && !isValidSolanaPubkey(mint)) return null;
      const fastTimeout = this.timeoutMs > 0 ? Math.min(this.timeoutMs, 1400) : undefined;
      const big = await this.call("getTokenLargestAccounts", [mint], fastTimeout, signal);
      if (!Array.isArray(big?.value)) return null;
      const parsed = big.value
        .map((v: any) =>
          v?.amount === null || v?.amount === undefined || v?.amount === "" ? Number.NaN : Number(v.amount),
        )
        .filter((n: number) => Number.isFinite(n) && n >= 0);
      return parsed.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  }
  async getMintInfo(mint: string): Promise<MintInfo> {
    const empty: MintInfo = { mint, exists: false, decimals: null, supply: null, mintAuthority: null, freezeAuthority: null, top1Pct: null, top10Pct: null };
    if (!isSolanaAddress(mint)) return empty;
    if (this.timeoutMs > 0 && !isValidSolanaPubkey(mint)) return empty;
    const largestAbort = new AbortController();
    const largestPromise = this.fetchLargestAccountsBestEffort(mint, largestAbort.signal);
    let acc: any;
    try {
      acc = await this.call("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
    } catch (e) {
      largestAbort.abort();
      await largestPromise;
      throw e;
    }
    const info = acc?.value?.data?.parsed?.info;
    if (!info || acc.value.data.parsed.type !== "mint") {
      largestAbort.abort();
      await largestPromise;
      return empty;
    }
    const out: MintInfo = {
      mint, exists: true, decimals: info.decimals ?? null, supply: info.supply ?? null,
      mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null,
      top1Pct: null, top10Pct: null,
    };
    const amts = await largestPromise;
    const total = Number(info.supply);
    if (amts && amts.length && Number.isFinite(total) && total > 0) {
      out.top1Pct = Math.min(100, (amts[0] / total) * 100);
      out.top10Pct = Math.min(100, (amts.slice(0, 10).reduce((a, b) => a + b, 0) / total) * 100);
    }
    return out;
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const res = await this.call("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const blockhash = typeof res?.value?.blockhash === "string" ? res.value.blockhash.trim() : "";
    decodeSolanaPubkey(blockhash);
    const lastValidBlockHeight = Number(res?.value?.lastValidBlockHeight ?? 0);
    return {
      blockhash,
      lastValidBlockHeight: Number.isFinite(lastValidBlockHeight) ? lastValidBlockHeight : 0,
    };
  }
}
