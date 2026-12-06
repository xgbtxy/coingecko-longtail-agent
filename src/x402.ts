import { SOLANA_USDC_MINT } from "./types.js";

export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DESCRIPTION = "Premium Solana long-tail due-diligence dossier (Data by CoinGecko API)";

export interface X402Config {
  payTo: string; priceUsdc: number; resource: string; facilitatorUrl?: string; devMode?: boolean; fetchFn?: typeof fetch;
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
  const encoded = btoa(JSON.stringify(body));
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

/** Returns true when the PAYMENT-SIGNATURE / X-PAYMENT header is accepted. */
export async function verifyPayment(header: string | undefined, c: X402Config): Promise<boolean> {
  if (!header) return false;
  if (c.devMode && header === "dev-paid") return true;
  if (!c.facilitatorUrl) return false;
  try {
    const f = c.fetchFn ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n));
    const req = paymentRequirements(c).accepts[0];
    const res = await f(c.facilitatorUrl.replace(/\/$/, "") + "/verify", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: 2, paymentPayload: tryDecodePayload(header), paymentHeader: header, paymentRequirements: req }),
    });
    if (!res.ok) return false;
    const j = (await res.json()) as { isValid?: boolean };
    return j.isValid === true;
  } catch { return false; }
}
