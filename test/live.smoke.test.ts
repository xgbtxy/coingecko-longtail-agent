import { describe, it, expect } from "vitest";
import { CoinGeckoClient } from "../src/coingecko.js";
import { SolanaRpc } from "../src/solana.js";
import { Sentinel } from "../src/agent.js";

// Optional live smoke test: LIVE=1 npx vitest run test/live.smoke.test.ts
describe.skipIf(process.env.LIVE !== "1")("live smoke", () => {
  it("scans real Solana pools via CoinGecko Onchain", async () => {
    const s = new Sentinel({ cg: new CoinGeckoClient({ apiKey: process.env.COINGECKO_API_KEY || undefined }), rpc: new SolanaRpc(process.env.SOLANA_RPC_URL) });
    const r = await s.scan(5);
    expect(r.attribution).toBe("Data by CoinGecko API");
    expect(r.count).toBeGreaterThan(0);
  }, 30_000);
});
