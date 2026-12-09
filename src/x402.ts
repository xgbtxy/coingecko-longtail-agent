import { ATTRIBUTION, SOLANA_USDC_MINT } from "./types.js";

export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const DEFAULT_PRICE_USDC = 0.02;
const MAX_PAYMENT_HEADER_LEN = 16_384;
const DEFAULT_FACILITATOR_TIMEOUT_MS = 10_000;
const HEADER_CTRL_CHARS = /[\x00-\x1f\x7f]/;
const DESCRIPTION = "Premium Solana long-tail due-diligence dossier (Data by CoinGecko API)";

export function normalizePriceUsdc(raw: unknown, fallback = DEFAULT_PRICE_USDC): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export interface X402Config {
  payTo: string;
  priceUsdc: number;
  resource: string;
  facilitatorUrl?: string;
  devMode?: boolean;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface SettlementReceipt {
  success: boolean;
  transaction?: string;
  network?: string;
  payer?: string;
  errorReason?: string;
  [k: string]: unknown;
}

export type VerifyDetailedResult =
  | { ok: true; payer?: string }
  | { ok: false; error: string };

export type SettleResult =
  | { ok: true; receipt: SettlementReceipt; headerValue: string }
  | { ok: false; error: string };

export type VerifyAndSettleResult =
  | { ok: true; stage: "settled"; receipt: SettlementReceipt; headerValue: string }
  | { ok: false; stage: "verify" | "settle"; error: string };

function toBase64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function encodePaymentResponse(receipt: Record<string, unknown>): string {
  return toBase64(JSON.stringify(receipt));
}

export function paymentRequirements(c: X402Config) {
  const price = normalizePriceUsdc(c.priceUsdc);
  const amount = String(Math.max(1, Math.round(price * 1_000_000)));
  return {
    x402Version: 2,
    error: "payment required",
    resource: { url: c.resource, description: DESCRIPTION, mimeType: "application/json" },
    accepts: [{
      scheme: "exact" as const,
      network: SOLANA_MAINNET,
      amount,
      asset: SOLANA_USDC_MINT,
      payTo: c.payTo.trim(),
      maxTimeoutSeconds: 60,
      resource: c.resource,
      description: DESCRIPTION,
      extra: { name: "USDC", decimals: 6 },
    }],
  };
}

export function paymentRequiredResponse(
  c: X402Config,
  extraHeaders: Record<string, string> = {},
  verificationError?: string,
): Response {
  const reqBody = paymentRequirements(c);
  const encoded = toBase64(JSON.stringify(reqBody));
  const body = verificationError
    ? { ...reqBody, verificationError, attribution: ATTRIBUTION }
    : reqBody;
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: { "content-type": "application/json", "PAYMENT-REQUIRED": encoded, ...extraHeaders },
  });
}

export function settlementFailedResponse(
  c: X402Config,
  detail: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const reqBody = paymentRequirements(c);
  const encoded = toBase64(JSON.stringify(reqBody));
  const body = {
    ...reqBody,
    error: "payment settlement failed",
    settlementError: detail,
    attribution: ATTRIBUTION,
  };
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: { "content-type": "application/json", "PAYMENT-REQUIRED": encoded, ...extraHeaders },
  });
}

function tryDecodePayload(header: string): unknown {
  try {
    const bin = atob(header);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.parse(decoded);
  } catch {
    return header;
  }
}

function validatePaymentHeader(raw: string | undefined): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { ok: false, error: "missing payment header" };
  if (trimmed.length > MAX_PAYMENT_HEADER_LEN) return { ok: false, error: "payment header exceeds maximum size" };
  if (HEADER_CTRL_CHARS.test(trimmed)) return { ok: false, error: "payment header contains invalid control characters" };
  return { ok: true, value: trimmed };
}

async function fetchFacilitator(url: string, init: RequestInit, c: X402Config): Promise<Response> {
  const f = c.fetchFn ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n));
  const timeoutMs = c.timeoutMs ?? (c.fetchFn ? 0 : DEFAULT_FACILITATOR_TIMEOUT_MS);
  if (!timeoutMs) return f(url, init);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await f(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function facilitatorBody(header: string, c: X402Config): string {
  const req = paymentRequirements(c).accepts[0];
  return JSON.stringify({
    x402Version: 2,
    paymentPayload: tryDecodePayload(header),
    paymentHeader: header,
    paymentRequirements: req,
  });
}

/** Verifies PAYMENT-SIGNATURE / X-PAYMENT via the configured facilitator /verify endpoint. */
export async function verifyPaymentDetailed(header: string | undefined, c: X402Config): Promise<VerifyDetailedResult> {
  const hdrCheck = validatePaymentHeader(header);
  if (!hdrCheck.ok) return hdrCheck;
  const cleanHeader = hdrCheck.value;
  if (!c.payTo || !c.payTo.trim()) return { ok: false, error: "recipient payTo address not configured" };
  if (c.devMode && cleanHeader === "dev-paid") return { ok: true, payer: "dev-mode" };
  if (!c.facilitatorUrl || !c.facilitatorUrl.trim()) return { ok: false, error: "facilitator URL not configured" };
  try {
    const res = await fetchFacilitator(c.facilitatorUrl.trim().replace(/\/$/, "") + "/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: facilitatorBody(cleanHeader, c),
    }, c);
    let j: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        j = parsed as Record<string, unknown>;
      }
    } catch {
      j = null;
    }
    if (!res.ok) {
      const reason = j && typeof (j.invalidReason ?? j.errorReason ?? j.error) === "string"
        ? `: ${String(j.invalidReason ?? j.errorReason ?? j.error)}`
        : "";
      return { ok: false, error: `facilitator /verify HTTP ${res.status}${reason}` };
    }
    if (j?.isValid === true) {
      return { ok: true, payer: typeof j.payer === "string" ? j.payer : undefined };
    }
    const invalidReason = j && typeof (j.invalidReason ?? j.errorReason ?? j.error) === "string"
      ? String(j.invalidReason ?? j.errorReason ?? j.error)
      : "payment verification failed";
    return { ok: false, error: invalidReason };
  } catch (e) {
    return { ok: false, error: `facilitator /verify unreachable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Returns true when the PAYMENT-SIGNATURE / X-PAYMENT header is accepted by /verify. */
export async function verifyPayment(header: string | undefined, c: X402Config): Promise<boolean> {
  return (await verifyPaymentDetailed(header, c)).ok;
}

/** Settles a verified payment via facilitator /settle (fail-closed) and builds Base64 PAYMENT-RESPONSE header. */
export async function settlePayment(header: string | undefined, c: X402Config): Promise<SettleResult> {
  const hdrCheck = validatePaymentHeader(header);
  if (!hdrCheck.ok) return hdrCheck;
  const cleanHeader = hdrCheck.value;
  if (!c.payTo || !c.payTo.trim()) return { ok: false, error: "recipient payTo address not configured" };
  if (c.devMode && cleanHeader === "dev-paid") {
    const receipt: SettlementReceipt = {
      success: true,
      transaction: "dev-mode-settled",
      network: SOLANA_MAINNET,
      payer: "dev-mode",
    };
    return { ok: true, receipt, headerValue: encodePaymentResponse(receipt) };
  }
  if (!c.facilitatorUrl || !c.facilitatorUrl.trim()) return { ok: false, error: "facilitator URL not configured" };
  try {
    const res = await fetchFacilitator(c.facilitatorUrl.trim().replace(/\/$/, "") + "/settle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: facilitatorBody(cleanHeader, c),
    }, c);
    let j: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        j = parsed as Record<string, unknown>;
      }
    } catch {
      j = null;
    }
    if (!res.ok) {
      const detail = j && typeof (j.errorReason ?? j.error) === "string" ? `: ${String(j.errorReason ?? j.error)}` : "";
      return { ok: false, error: `facilitator /settle HTTP ${res.status}${detail}` };
    }
    const explicitError =
      j && typeof (j.errorReason ?? j.error) === "string" && String(j.errorReason ?? j.error).trim().length > 0
        ? String(j.errorReason ?? j.error).trim()
        : null;
    const confirmed =
      Boolean(j)
      && j!.success !== false
      && j!.settled !== false
      && !explicitError
      && (j!.success === true || j!.settled === true);
    if (!confirmed || !j) {
      return { ok: false, error: explicitError ?? "facilitator did not confirm settlement" };
    }
    const txSig =
      typeof j.transaction === "string" && j.transaction.trim()
        ? j.transaction.trim()
        : typeof j.txHash === "string" && j.txHash.trim()
          ? j.txHash.trim()
          : undefined;
    const receipt: SettlementReceipt = {
      ...j,
      success: true,
      network: typeof j.network === "string" && j.network.trim() ? j.network.trim() : SOLANA_MAINNET,
      ...(txSig ? { transaction: txSig } : {}),
    };
    return { ok: true, receipt, headerValue: encodePaymentResponse(receipt) };
  } catch (e) {
    return { ok: false, error: `facilitator /settle error: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** End-to-end fail-closed payment verification followed by on-chain settlement via facilitator. */
export async function verifyAndSettlePayment(
  header: string | undefined,
  c: X402Config,
): Promise<VerifyAndSettleResult> {
  const v = await verifyPaymentDetailed(header, c);
  if (!v.ok) return { ok: false, stage: "verify", error: v.error };
  const s = await settlePayment(header, c);
  if (!s.ok) return { ok: false, stage: "settle", error: s.error };
  return { ok: true, stage: "settled", receipt: s.receipt, headerValue: s.headerValue };
}
