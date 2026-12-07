import { ATTRIBUTION, SOLANA_USDC_MINT } from "./types.js";

export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DESCRIPTION = "Premium Solana long-tail due-diligence dossier (Data by CoinGecko API)";

export interface X402Config {
  payTo: string;
  priceUsdc: number;
  resource: string;
  facilitatorUrl?: string;
  devMode?: boolean;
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
  const amount = String(Math.round(c.priceUsdc * 1_000_000));
  return {
    x402Version: 2,
    error: "payment required",
    resource: { url: c.resource, description: DESCRIPTION, mimeType: "application/json" },
    accepts: [{
      scheme: "exact" as const,
      network: SOLANA_MAINNET,
      amount,
      asset: SOLANA_USDC_MINT,
      payTo: c.payTo,
      maxTimeoutSeconds: 60,
      resource: c.resource,
      description: DESCRIPTION,
      extra: { name: "USDC", decimals: 6 },
    }],
  };
}

export function paymentRequiredResponse(c: X402Config, extraHeaders: Record<string, string> = {}): Response {
  const body = paymentRequirements(c);
  const encoded = toBase64(JSON.stringify(body));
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
    return JSON.parse(atob(header));
  } catch {
    return header;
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
  if (!header) return { ok: false, error: "missing payment header" };
  if (c.devMode && header === "dev-paid") return { ok: true, payer: "dev-mode" };
  if (!c.facilitatorUrl) return { ok: false, error: "facilitator URL not configured" };
  try {
    const f = c.fetchFn ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n));
    const res = await f(c.facilitatorUrl.replace(/\/$/, "") + "/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: facilitatorBody(header, c),
    });
    if (!res.ok) return { ok: false, error: `facilitator /verify HTTP ${res.status}` };
    const j = (await res.json()) as { isValid?: boolean; invalidReason?: string; payer?: string };
    if (j?.isValid === true) return { ok: true, payer: j.payer };
    return { ok: false, error: j?.invalidReason || "payment verification failed" };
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
  if (!header) return { ok: false, error: "missing payment header" };
  if (c.devMode && header === "dev-paid") {
    const receipt: SettlementReceipt = {
      success: true,
      transaction: "dev-mode-settled",
      network: SOLANA_MAINNET,
      payer: "dev-mode",
    };
    return { ok: true, receipt, headerValue: encodePaymentResponse(receipt) };
  }
  if (!c.facilitatorUrl) return { ok: false, error: "facilitator URL not configured" };
  try {
    const f = c.fetchFn ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n));
    const res = await f(c.facilitatorUrl.replace(/\/$/, "") + "/settle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: facilitatorBody(header, c),
    });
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
    if (!j || (j.success !== true && j.settled !== true)) {
      const reason = j && typeof (j.errorReason ?? j.error) === "string"
        ? String(j.errorReason ?? j.error)
        : "facilitator did not confirm settlement";
      return { ok: false, error: reason };
    }
    const receipt: SettlementReceipt = {
      ...j,
      success: true,
      network: typeof j.network === "string" ? j.network : SOLANA_MAINNET,
      ...(typeof j.transaction === "string"
        ? { transaction: j.transaction }
        : typeof j.txHash === "string"
          ? { transaction: j.txHash }
          : {}),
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
