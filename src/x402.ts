import { SOLANA_USDC_MINT } from "./types.js";

export interface X402Config {
  payTo: string; priceUsdc: number; resource: string; facilitatorUrl?: string; devMode?: boolean; fetchFn?: typeof fetch;
}

export function paymentRequirements(c: X402Config) {
  return {
    x402Version: 1,
    error: "X-PAYMENT header is required",
    accepts: [{
      scheme: "exact", network: "solana", maxAmountRequired: String(Math.round(c.priceUsdc * 1_000_000)),
      resource: c.resource, description: "Premium Solana long-tail due-diligence dossier (Data by CoinGecko API)",
      mimeType: "application/json", payTo: c.payTo, maxTimeoutSeconds: 60, asset: SOLANA_USDC_MINT,
      extra: { name: "USDC", decimals: 6 },
    }],
  };
}

/** Returns true when the X-PAYMENT header is accepted. */
export async function verifyPayment(header: string | undefined, c: X402Config): Promise<boolean> {
  if (!header) return false;
  if (c.devMode && header === "dev-paid") return true;
  if (!c.facilitatorUrl) return false;
  try {
    const f = c.fetchFn ?? ((i: RequestInfo | URL, n?: RequestInit) => fetch(i, n));
    const res = await f(c.facilitatorUrl.replace(/\/$/, "") + "/verify", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: 1, paymentHeader: header, paymentRequirements: paymentRequirements(c).accepts[0] }),
    });
    if (!res.ok) return false;
    const j = (await res.json()) as { isValid?: boolean };
    return j.isValid === true;
  } catch { return false; }
}
