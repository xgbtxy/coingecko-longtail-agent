import { describe, it, expect } from "vitest";
import { CoinGeckoClient } from "../src/coingecko.js";
import { DEFAULT_SOLANA_RPC_ENDPOINTS, SolanaRpc } from "../src/solana.js";
import { JupiterClient } from "../src/jupiter.js";
import { Sentinel } from "../src/agent.js";
import { deserializeSolanaLegacyTx } from "../src/solana-tx.js";
import { MEMO_PROGRAM_ID } from "../src/memo.js";
import { ATTRIBUTION } from "../src/types.js";

const LIVE_WORKER_URL = (
  process.env.LIVE_WORKER_URL || "https://coingecko-longtail-agent.yan8925298.workers.dev"
).replace(/\/$/, "");
const SAMPLE_PAYER = "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3";

// Cross-platform live smoke verification (skipped in offline CI; run via `npm run test:live`)
describe.skipIf(process.env.LIVE !== "1")("live smoke (CoinGecko Onchain + Solana RPC + Jupiter + Production Worker)", () => {
  const buildLiveSentinel = () =>
    new Sentinel({
      cg: new CoinGeckoClient({
        apiKey: process.env.COINGECKO_API_KEY || undefined,
        plan: process.env.COINGECKO_PLAN === "pro" ? "pro" : "demo",
      }),
      rpc: new SolanaRpc(
        process.env.SOLANA_RPC_URL
          ? [process.env.SOLANA_RPC_URL, ...DEFAULT_SOLANA_RPC_ENDPOINTS]
          : DEFAULT_SOLANA_RPC_ENDPOINTS,
      ),
      jupiter: new JupiterClient({ baseUrl: process.env.JUPITER_QUOTE_URL || undefined }),
    });

  it("scans real Solana pools via CoinGecko Onchain (megafilter + fallback)", async () => {
    const s = buildLiveSentinel();
    const r = await s.scan(5, 1_000, { mode: "megafilter", minReserveUsd: 10_000, minVolume24hUsd: 5_000 });
    expect(r.attribution).toBe(ATTRIBUTION);
    expect(r.count).toBeGreaterThan(0);
    expect(r.citations[0]?.id).toBe("CG-SCAN-FEED");
  }, 30_000);

  it("executes real pre-trade swap price check (CoinGecko spot vs Jupiter USDC quote + Solana Mainnet RPC)", async () => {
    const s = buildLiveSentinel();
    const report = await s.checkSwapPrice("BONK", 1_000);
    expect(report.attribution).toBe(ATTRIBUTION);
    expect(report.mint).toBe("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    expect(report.coingeckoSpotUsd).toBeGreaterThan(0);
    expect(report.jupiterExecUsd).toBeGreaterThan(0);
    expect(report.gapBps).not.toBeNull();
    expect(["SAFE", "WARN", "BLOCK"]).toContain(report.verdict);
    expect(report.citations.length).toBeGreaterThanOrEqual(5);
    expect(report.attestation.instruction.programId).toBe(MEMO_PROGRAM_ID);
  }, 30_000);

  it("verifies deployed Cloudflare Worker (/health, Pro megafilter, Solana Actions/Blinks v2 unsigned tx, x402 402, MCP)", async () => {
    const [healthRes, scanRes, actManifestRes, x402Res, mcpRes] = await Promise.all([
      fetch(`${LIVE_WORKER_URL}/health`),
      fetch(`${LIVE_WORKER_URL}/scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000&limit=3`),
      fetch(`${LIVE_WORKER_URL}/actions.json`),
      fetch(`${LIVE_WORKER_URL}/premium/analyze`),
      fetch(`${LIVE_WORKER_URL}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    ]);

    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; attribution: string };
    expect(health.ok).toBe(true);
    expect(health.attribution).toBe(ATTRIBUTION);

    expect(scanRes.status).toBe(200);
    const scan = (await scanRes.json()) as { attribution: string; count: number; mode: string };
    expect(scan.attribution).toBe(ATTRIBUTION);
    expect(scan.mode).toBe("megafilter");
    expect(scan.count).toBeGreaterThan(0);

    expect(actManifestRes.status).toBe(200);
    expect(actManifestRes.headers.get("X-Action-Version")).toBe("2.1.3");

    expect(x402Res.status).toBe(402);
    expect(x402Res.headers.get("PAYMENT-REQUIRED")).toBeTruthy();

    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as { result: { tools: unknown[] } };
    expect(mcpJson.result.tools).toHaveLength(5);

    const blinkPostRes = await fetch(`${LIVE_WORKER_URL}/api/actions/attest?q=BONK`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account: SAMPLE_PAYER }),
    });
    expect(blinkPostRes.status).toBe(200);
    const blinkBody = (await blinkPostRes.json()) as { type: string; transaction: string };
    expect(blinkBody.type).toBe("transaction");
    const decoded = deserializeSolanaLegacyTx(blinkBody.transaction);
    expect(decoded.isUnsigned).toBe(true);
    expect(decoded.accountKeys).toEqual([SAMPLE_PAYER, MEMO_PROGRAM_ID]);
    expect(decoded.instructions[0]?.dataUtf8).toContain("cg-longtail-agent:v1:");

    const gateGetRes = await fetch(`${LIVE_WORKER_URL}/api/actions/price-check?q=BONK&amountUsd=1000`);
    expect(gateGetRes.status).toBe(200);
    expect(gateGetRes.headers.get("X-Action-Version")).toBe("2.1.3");
    const gateCard = (await gateGetRes.json()) as { type: string; title: string };
    expect(gateCard.type).toBe("action");
    expect(gateCard.title).toContain("Swap Gate");

    const gatePostRes = await fetch(`${LIVE_WORKER_URL}/api/actions/price-check?q=BONK&amountUsd=1000`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account: SAMPLE_PAYER }),
    });
    expect(gatePostRes.status).toBe(200);
    expect(gatePostRes.headers.get("X-Action-Version")).toBe("2.1.3");
    const gatePostBody = (await gatePostRes.json()) as { type: string; transaction: string; priceCheck: { verdict: string } };
    expect(gatePostBody.type).toBe("transaction");
    expect(["SAFE", "WARN", "BLOCK"]).toContain(gatePostBody.priceCheck.verdict);
    const decodedGate = deserializeSolanaLegacyTx(gatePostBody.transaction);
    expect(decodedGate.isUnsigned).toBe(true);
    expect(decodedGate.accountKeys).toEqual([SAMPLE_PAYER, MEMO_PROGRAM_ID]);
    expect(decodedGate.instructions[0]?.dataUtf8).toContain("cg-longtail-agent:v1:");
  }, 45_000);
});
