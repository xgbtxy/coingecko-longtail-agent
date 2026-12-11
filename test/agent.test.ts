import { describe, it, expect } from "vitest";
import type { AddressInfo } from "node:net";
import { CoinGeckoClient, normalizeHoneypot, parseOhlcvCandles, parsePool, parseTokenIntel, parseTradeForensics } from "../src/coingecko.js";
import { SolanaRpc, isSolanaAddress } from "../src/solana.js";
import { Sentinel, synthesizeWhyItMoved, buildCitations } from "../src/agent.js";
import { scoreRisk, classifyPingPongWash } from "../src/risk.js";
import { fixtureFetch, FIXTURE_BLOCKHASH, FIXTURE_MINTS } from "../src/fixtures.js";
import {
  base64ToUint8,
  buildUnsignedMemoTransaction,
  bytesEqual,
  decodeBase58,
  decodeCompactU16,
  decodeSolanaPubkey,
  deserializeSolanaLegacyTx,
  encodeBase58,
  encodeCompactU16,
  isValidSolanaPubkey,
  uint8ToBase64,
} from "../src/solana-tx.js";
import { createApp } from "../src/server.js";
import { handleWeb } from "../src/app.js";
import { normalizePriceUsdc, paymentRequirements, settlePayment, SOLANA_MAINNET, verifyAndSettlePayment, verifyPayment, verifyPaymentDetailed } from "../src/x402.js";
import { CANONICAL_SOLANA_MINTS, parseDexScreenerPair } from "../src/dexscreener.js";
import fs from "node:fs";
import path from "node:path";
import { ATTRIBUTION, SOLANA_USDC_MINT } from "../src/types.js";

const mk = () => new Sentinel({ cg: new CoinGeckoClient({ fetchFn: fixtureFetch }), rpc: new SolanaRpc(undefined, fixtureFetch) });

describe("address validation", () => {
  it("accepts base58 mints, rejects junk", () => {
    expect(isSolanaAddress(SOLANA_USDC_MINT)).toBe(true);
    expect(isSolanaAddress("0xabc")).toBe(false);
    expect(isSolanaAddress("short")).toBe(false);
    expect(isSolanaAddress(FIXTURE_MINTS.rug)).toBe(true);
  });
});

describe("coingecko client", () => {
  it("sets demo/pro auth headers and base urls", async () => {
    const seen: { url: string; h: Record<string, string> }[] = [];
    const spy = (async (u: unknown, i?: RequestInit) => { seen.push({ url: String(u), h: i?.headers as Record<string, string> }); return new Response(JSON.stringify({ data: [] })); }) as typeof fetch;
    await new CoinGeckoClient({ apiKey: "K", fetchFn: spy }).newPools();
    await new CoinGeckoClient({ apiKey: "P", plan: "pro", fetchFn: spy }).trendingPools();
    expect(seen[0].url).toContain("api.coingecko.com/api/v3/onchain/networks/solana/new_pools");
    expect(seen[0].h["x-cg-demo-api-key"]).toBe("K");
    expect(seen[1].url).toContain("pro-api.coingecko.com");
    expect(seen[1].h["x-cg-pro-api-key"]).toBe("P");
  });
  it("throws on HTTP errors", async () => {
    const bad = (async () => new Response("no", { status: 429 })) as typeof fetch;
    await expect(new CoinGeckoClient({ fetchFn: bad }).newPools()).rejects.toThrow(/429/);
  });
  it("falls back to public GeckoTerminal v2 when keyless onchain returns 403", async () => {
    const seen: string[] = [];
    const fn = (async (u: unknown) => {
      seen.push(String(u));
      if (String(u).includes("api.coingecko.com")) return new Response("forbidden", { status: 403 });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    await expect(new CoinGeckoClient({ fetchFn: fn }).trendingPools()).resolves.toEqual([]);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("api.geckoterminal.com/api/v2/networks/solana/trending_pools");
  });
  it("parsePool tolerates missing fields", () => {
    expect(parsePool({})).toBeNull();
    const p = parsePool({ attributes: { name: "A / B" }, relationships: { base_token: { data: { id: "solana_Mint" } } } });
    expect(p?.mint).toBe("Mint");
    expect(p?.liquidityUsd).toBe(0);
  });
});

describe("solana rpc", () => {
  it("reads mint authorities and concentration", async () => {
    const m = await new SolanaRpc(undefined, fixtureFetch).getMintInfo(FIXTURE_MINTS.rug);
    expect(m.exists).toBe(true);
    expect(m.mintAuthority).not.toBeNull();
    expect(m.top1Pct).toBeCloseTo(60, 1);
  });
  it("flags non-existent mint", async () => {
    const m = await new SolanaRpc(undefined, fixtureFetch).getMintInfo("Nope".padEnd(40, "1"));
    expect(m.exists).toBe(false);
  });
  it("surfaces RPC errors", async () => {
    const err = (async () => new Response(JSON.stringify({ error: { message: "boom" } }))) as typeof fetch;
    await expect(new SolanaRpc("http://x", err).getMintInfo(FIXTURE_MINTS.solid)).rejects.toThrow(/boom/);
  });
});

describe("risk scoring", () => {
  it("is deterministic and ranks rug > wash > solid", async () => {
    const s = mk();
    const [solid, rug, wash] = await Promise.all([FIXTURE_MINTS.solid, FIXTURE_MINTS.rug, FIXTURE_MINTS.wash].map((m) => s.analyze(m)));
    expect(solid.risk!.level).toBe("LOW");
    expect(rug.risk!.level).toBe("CRITICAL");
    expect(rug.risk!.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["LIQ_CRITICAL", "MINT_AUTH", "FREEZE_AUTH", "PARABOLIC", "TOP1_HOLDER", "NEW_POOL"]));
    expect(wash.risk!.flags.map((f) => f.code)).toContain("WASH_VOLUME");
    expect(wash.risk!.anomalyScore).toBeGreaterThanOrEqual(40);
    expect(rug.risk!.score).toBeGreaterThan(wash.risk!.score);
    expect(wash.risk!.score).toBeGreaterThan(solid.risk!.score);
    const again = scoreRisk(rug.pool!, rug.mintInfo, Date.parse(rug.generatedAt), {
      tokenIntel: rug.tokenIntel,
      tradeForensics: rug.tradeForensics,
    });
    expect(again).toEqual(rug.risk);
  });
  it("score is capped at 100", async () => {
    const d = await mk().analyze(FIXTURE_MINTS.rug);
    const p = { ...d.pool!, liquidityUsd: 1, buys24h: 0, sells24h: 0 };
    expect(scoreRisk(p, { ...d.mintInfo!, exists: false }).score).toBeLessThanOrEqual(100);
  });
});

describe("sentinel", () => {
  it("dossier carries attribution in json and markdown", async () => {
    const d = await mk().analyze(FIXTURE_MINTS.solid);
    expect(d.attribution).toBe(ATTRIBUTION);
    expect(d.markdown).toContain("Data by CoinGecko API");
    expect(d.premium).toBeUndefined();
  });
  it("premium adds notes", async () => {
    const d = await mk().analyze(FIXTURE_MINTS.wash, "premium");
    expect(d.premium?.notes.length).toBeGreaterThan(1);
    expect(d.markdown).toContain("Premium");
  });
  it("resolves free-text query", async () => {
    const d = await mk().analyze("ruggy");
    expect(d.mint).toBe(FIXTURE_MINTS.rug);
  });
  it("errors on unknown query; unknown mint yields UNKNOWN verdict", async () => {
    await expect(mk().analyze("zzzzzz")).rejects.toThrow(/No Solana pool/);
    const d = await mk().analyze("Nope".padEnd(40, "1"));
    expect(d.risk).toBeNull();
    expect(d.verdict).toMatch(/UNKNOWN/);
  });
  it("still works if RPC fails", async () => {
    const s = new Sentinel({ cg: new CoinGeckoClient({ fetchFn: fixtureFetch }), rpc: new SolanaRpc("http://x", (async () => { throw new Error("down"); }) as typeof fetch) });
    const d = await s.analyze(FIXTURE_MINTS.solid);
    expect(d.mintInfo).toBeNull();
    expect(d.risk).not.toBeNull();
  });
  it("scan dedupes and ranks", async () => {
    const r = await mk().scan(10);
    expect(r.attribution).toBe(ATTRIBUTION);
    expect(r.count).toBe(3);
    expect(r.results[0].opportunity).toBeGreaterThanOrEqual(r.results[2].opportunity);
  });
});

describe("x402", () => {
  const cfg = { payTo: "PubAddr1111111111111111111111111111111111", priceUsdc: 0.02, resource: "/r" };
  it("builds solana usdc x402 v2 requirements", () => {
    const req = paymentRequirements(cfg);
    expect(req.x402Version).toBe(2);
    const a = req.accepts[0];
    expect(a.network).toBe(SOLANA_MAINNET); expect(a.asset).toBe(SOLANA_USDC_MINT); expect(a.amount).toBe("20000");
  });
  it("rejects missing/unknown payment, accepts dev header only in dev mode", async () => {
    expect(await verifyPayment(undefined, cfg)).toBe(false);
    expect(await verifyPayment("dev-paid", cfg)).toBe(false);
    expect(await verifyPayment("dev-paid", { ...cfg, devMode: true })).toBe(true);
  });
  it("delegates to facilitator", async () => {
    const ok = (async () => new Response(JSON.stringify({ isValid: true }))) as typeof fetch;
    const no = (async () => new Response(JSON.stringify({ isValid: false }))) as typeof fetch;
    expect(await verifyPayment("tok", { ...cfg, facilitatorUrl: "http://f", fetchFn: ok })).toBe(true);
    expect(await verifyPayment("tok", { ...cfg, facilitatorUrl: "http://f", fetchFn: no })).toBe(false);
  });
});

describe("http server", () => {
  async function withServer(x402: { payTo: string; priceUsdc: number; devMode?: boolean }, fn: (base: string) => Promise<void>) {
    const app = createApp({ sentinel: mk(), x402 });
    await new Promise<void>((r) => app.listen(0, r));
    try { await fn(`http://127.0.0.1:${(app.address() as AddressInfo).port}`); } finally { app.close(); }
  }
  it("free summary, premium 402 challenge, paid premium", async () => {
    await withServer({ payTo: "PubAddr1111111111111111111111111111111111", priceUsdc: 0.02, devMode: true }, async (b) => {
      const free = await (await fetch(`${b}/analyze?q=${FIXTURE_MINTS.rug}`)).json();
      expect(free.attribution).toBe(ATTRIBUTION); expect(free.markdown).toBeUndefined(); expect(free.level).toBe("CRITICAL");
      const r402 = await fetch(`${b}/premium/analyze?q=${FIXTURE_MINTS.rug}`);
      expect(r402.status).toBe(402);
      expect(r402.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
      expect((await r402.json()).accepts[0].network).toBe(SOLANA_MAINNET);
      const paid = await fetch(`${b}/premium/analyze?q=${FIXTURE_MINTS.rug}`, { headers: { "x-payment": "dev-paid" } });
      expect(paid.status).toBe(200);
      expect(paid.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
      const decodedReceipt = JSON.parse(atob(paid.headers.get("PAYMENT-RESPONSE")!));
      expect(decodedReceipt.success).toBe(true);
      const pj = await paid.json(); expect(pj.mode).toBe("premium"); expect(pj.markdown).toContain("Data by CoinGecko API");
    });
  });
  it("503 when paywall unconfigured, 400 on missing q, 404 route", async () => {
    await withServer({ payTo: "", priceUsdc: 0.02 }, async (b) => {
      expect((await fetch(`${b}/premium/analyze?q=x`)).status).toBe(503);
      expect((await fetch(`${b}/analyze`)).status).toBe(400);
      expect((await fetch(`${b}/nope`)).status).toBe(404);
      expect((await (await fetch(`${b}/health`)).json()).attribution).toBe(ATTRIBUTION);
    });
  });
  it("mcp initialize, tools/list and tools/call (including compare_longtail_tokens)", async () => {
    await withServer({ payTo: "", priceUsdc: 0.02 }, async (b) => {
      const post = (body: unknown) => fetch(`${b}/mcp`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
      const init = await post({ jsonrpc: "2.0", id: 0, method: "initialize" });
      expect(init.result.serverInfo.version).toBe("0.5.1");
      expect(init.result.capabilities).toEqual({ tools: { listChanged: false } });
      const tools = (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools;
      expect(tools).toHaveLength(5);
      expect(tools.map((t: { name: string }) => t.name)).toEqual(["analyze_token", "explain_price_move", "scan_longtail", "compare_longtail_tokens", "check_swap_quote"]);
      for (const tool of tools) {
        expect(typeof tool.title).toBe("string");
        expect(tool.title.length).toBeGreaterThan(3);
        expect(tool.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
      }
      const c = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "analyze_token", arguments: { target: FIXTURE_MINTS.solid } } });
      expect(c.result.content[0].text).toContain("Data by CoinGecko API");
      const cmp = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "compare_longtail_tokens", arguments: { targets: [FIXTURE_MINTS.rug, FIXTURE_MINTS.solid] } } });
      const cmpJson = JSON.parse(cmp.result.content[0].text);
      expect(cmpJson.attribution).toBe(ATTRIBUTION);
      expect(cmpJson.matrix[0].mint).toBe(FIXTURE_MINTS.solid);
      expect((await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "compare_longtail_tokens", arguments: { targets: [FIXTURE_MINTS.rug] } } })).error.code).toBe(-32602);
      expect((await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "bad" } })).error.code).toBe(-32602);
    });
  });
});

import { JupiterClient, jupiterFixtureFetch, exitFlag, summarizeExit } from "../src/jupiter.js";
import { buildAttestation, decisionDigest, MEMO_PROGRAM_ID, canonicalJson } from "../src/memo.js";
import { JUPITER_FIXTURE_TABLE } from "../src/fixtures.js";

const mkJ = () => new Sentinel({ cg: new CoinGeckoClient({ fetchFn: fixtureFetch }), rpc: new SolanaRpc(undefined, fixtureFetch), jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch(JUPITER_FIXTURE_TABLE) }), now: () => new Date("2026-12-05T00:00:00Z") });

describe("jupiter exit liquidity", () => {
  it("healthy token has low slippage across all 3 tiers ($500/$2.5K/$10K) and maxSafeExitUsd = 10000", async () => {
    const d = await mkJ().analyze(FIXTURE_MINTS.solid);
    expect(d.exitLiquidity?.status).toBe("ok");
    expect(d.exitLiquidity!.probes.map((p) => p.sellUsd)).toEqual([500, 2500, 10000]);
    expect(d.exitLiquidity!.worstSlippagePct!).toBeLessThan(15);
    expect(d.exitLiquidity!.maxSafeExitUsd).toBe(10000);
    expect(d.exitLiquidity!.paperVsRealRatio).toBeCloseTo(1, 1);
    expect(d.risk!.flags.map((f) => f.code)).not.toContain("EXIT_SLIPPAGE");
    expect(d.markdown).toContain("Real exit liquidity");
    expect(d.markdown).toContain("$10,000");
  });
  it("thin real depth (paper liquidity) raises EXIT_SLIPPAGE, computes paperVsRealRatio & maxSafeExitUsd", async () => {
    const d = await mkJ().analyze(FIXTURE_MINTS.wash);
    expect(d.exitLiquidity?.status).toBe("illiquid");
    expect(d.exitLiquidity!.probes).toHaveLength(3);
    expect(d.exitLiquidity!.maxSafeExitUsd).toBe(500); // $500 is 11.1% (<=15%), $2.5K is 38.5%, $10K is 71.4%
    expect(d.exitLiquidity!.paperVsRealRatio).toBeCloseTo(7.5, 1); // $60k paper vs $8k executable depth
    expect(d.risk!.flags.map((f) => f.code)).toContain("EXIT_SLIPPAGE");
    const rug = await mkJ().analyze(FIXTURE_MINTS.rug);
    expect(rug.exitLiquidity!.maxSafeExitUsd).toBe(0); // even $500 loses 23.8%
  });
  it("no route yields NO_EXIT_ROUTE flag and maxSafeExitUsd = 0", () => {
    const x = summarizeExit([{ sellUsd: 500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 400" }]);
    expect(x.status).toBe("no_route");
    expect(x.maxSafeExitUsd).toBe(0);
    expect(exitFlag(x)?.code).toBe("NO_EXIT_ROUTE");
  });
  it("timeouts/failures never throw, set maxSafeExitUsd = null, and add no flag", async () => {
    const j = new JupiterClient({ fetchFn: (async () => { throw new Error("timeout"); }) as typeof fetch });
    const x = await j.simulateExit(FIXTURE_MINTS.solid, 6, 0.42);
    expect(x.status).toBe("unavailable");
    expect(x.maxSafeExitUsd).toBeNull();
    expect(exitFlag(x)).toBeNull();
    const s = new Sentinel({ cg: new CoinGeckoClient({ fetchFn: fixtureFetch }), rpc: new SolanaRpc(undefined, fixtureFetch), jupiter: j });
    expect((await s.analyze(FIXTURE_MINTS.solid)).risk).not.toBeNull();
  });
  it("uses configurable baseUrl and USDC output mint", async () => {
    let seen = "";
    const spy = (async (u: unknown) => { seen = String(u); return new Response("{}", { status: 400 }); }) as typeof fetch;
    await new JupiterClient({ baseUrl: "http://j.test/q", fetchFn: spy }).simulateExit(FIXTURE_MINTS.solid, 6, 1);
    expect(seen).toContain("http://j.test/q?inputMint=" + FIXTURE_MINTS.solid);
    expect(seen).toContain("outputMint=" + SOLANA_USDC_MINT);
  });
});

describe("memo attestation", () => {
  it("digest is deterministic and key-order independent", async () => {
    const a = await mkJ().analyze(FIXTURE_MINTS.rug);
    const b = await mkJ().analyze(FIXTURE_MINTS.rug);
    expect(a.attestation!.decisionDigest).toBe(b.attestation!.decisionDigest);
    expect(a.attestation!.decisionDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(decisionDigest({ ...a.attestation!.decision, level: "LOW" })).not.toBe(a.attestation!.decisionDigest);
  });
  it("builds unsigned Memo v2 instruction without keys", () => {
    const att = buildAttestation({ mint: "M", generatedAt: "t", level: "HIGH", score: 50, flags: ["X"], exitStatus: null, worstSlippagePct: null });
    expect(att.instruction.programId).toBe(MEMO_PROGRAM_ID);
    expect(att.instruction.keys).toEqual([]);
    expect(att.instruction.dataUtf8).toContain(att.instruction.digestSha256);
  });
});

describe("agent terminal UI", () => {
  it("GET / serves dark HTML with attribution in header and footer", async () => {
    const app = createApp({ sentinel: mk(), x402: { payTo: "", priceUsdc: 0.02 } });
    await new Promise<void>((r) => app.listen(0, r));
    try {
      const res = await fetch(`http://127.0.0.1:${(app.address() as AddressInfo).port}/`);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html.split("Data by CoinGecko API").length - 1).toBeGreaterThanOrEqual(3);
      expect(html).toContain("<footer>Data by CoinGecko API");
      expect(html).not.toMatch(/<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']https?:\/\//i);
    expect(html).toContain("https://glama.ai/mcp/connectors/io.github.xgbtxy/coingecko-longtail-agent");
    } finally { app.close(); }
  });
  it("handleWeb serves /.well-known/x402 and supports ?demo=1 fallback", async () => {
    const r = await handleWeb(new Request("https://w.test/.well-known/x402"), {
      sentinel: mk(), demoSentinel: mkJ(), x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02 },
    });
    expect(r.status).toBe(200);
    const meta = (await r.json()) as { x402Version: number; network: string; payTo: string };
    expect(meta.x402Version).toBe(2);
    expect(meta.network).toBe(SOLANA_MAINNET);
    expect(meta.payTo).toBe("BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3");

    const demoScan = await handleWeb(new Request("https://w.test/scan?limit=2&demo=1"), {
      sentinel: mk(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 },
    });
    expect(demoScan.status).toBe(200);
    const body = (await demoScan.json()) as { attribution: string; count: number };
    expect(body.attribution).toBe("Data by CoinGecko API");
    expect(body.count).toBeGreaterThan(0);

    const rateLimited = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: (async () => new Response("limit", { status: 429 })) as typeof fetch }),
      rpc: new SolanaRpc(undefined, fixtureFetch),
    });
    const fbScan = await handleWeb(new Request("https://w.test/scan?limit=2"), {
      sentinel: rateLimited, demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 },
    });
    expect(fbScan.status).toBe(200);
    const fbBody = (await fbScan.json()) as { fallbackNotice?: string; count: number };
    expect(fbBody.count).toBeGreaterThan(0);
    expect(fbBody.fallbackNotice).toContain("429");
  });
});

import { getSentinels } from "../src/worker.js";

describe("polish: 429 fallback, favicon, openapi, worker cache", () => {
  const o: any = { sentinel: undefined, x402: { payTo: "", priceUsdc: 0.02 } };
  it("falls back to GeckoTerminal on 429", async () => {
    const urls: string[] = [];
    const f = (async (u: any) => {
      urls.push(String(u));
      if (String(u).includes("api.coingecko.com")) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    const pools = await new CoinGeckoClient({ fetchFn: f }).trendingPools();
    expect(pools).toEqual([]);
    expect(urls[1]).toContain("api.geckoterminal.com/api/v2");
  });
  it("serves /favicon.ico", async () => {
    const r = await handleWeb(new Request("https://w.test/favicon.ico"), o);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("86400");
    expect(r.headers.get("content-type")).toContain("svg");
  });
  it("serves /openapi.json", async () => {
    const r = await handleWeb(new Request("https://w.test/openapi.json"), o);
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j.openapi).toBe("3.1.0");
    for (const p of ["/scan", "/analyze", "/premium/analyze", "/mcp"]) expect(j.paths[p]).toBeTruthy();
    expect(JSON.stringify(j)).toContain("CoinGecko");
  });
  it("worker reuses sentinels at module level", () => {
    const a = getSentinels({ COINGECKO_PLAN: "demo" });
    const b = getSentinels({ COINGECKO_PLAN: "demo" });
    const c = getSentinels({ COINGECKO_PLAN: "pro" });
    expect(a.liveSentinel).toBe(b.liveSentinel);
    expect(a.demoSentinel).toBe(b.demoSentinel);
    expect(c.liveSentinel).not.toBe(a.liveSentinel);
  });
});

describe("live scan -> analyze continuity", () => {
  const MINT = "LiveMint".padEnd(40, "1");
  const item = { attributes: { address: "PoolAddr1", name: "LIVE / SOL", base_token_price_usd: "0.01", reserve_in_usd: "50000", volume_usd: { h24: "20000" }, transactions: { h24: { buys: 100, sells: 80, buyers: 40, sellers: 30 } }, price_change_percentage: { h24: "5", h1: "1" }, pool_created_at: "2026-12-01T00:00:00Z" }, relationships: { base_token: { data: { id: "solana_" + MINT } } } };
  const f = (async (u: any) => {
    const s = String(u);
    if (s.includes("/tokens/")) return new Response("limit", { status: 429 });
    if (s.includes("new_pools") || s.includes("trending_pools")) return new Response(JSON.stringify({ data: [item] }), { status: 200 });
    return new Response("limit", { status: 429 });
  }) as typeof fetch;
  const mkLive = () => new Sentinel({ cg: new CoinGeckoClient({ fetchFn: f }), rpc: new SolanaRpc(undefined, fixtureFetch) });
  it("analyze after scan uses cached pools when tokenPools is 429", async () => {
    const s = mkLive();
    await s.scan(5);
    const d = await s.analyze(MINT);
    expect(d.pool?.name).toBe("LIVE / SOL");
    expect(d.risk).not.toBeNull();
    expect(d.verdict).not.toMatch(/UNKNOWN/);
    const byName = await s.analyze("live");
    expect(byName.mint).toBe(MINT);
  });
  it("analyze without scan recovers via new/trending pools", async () => {
    const d = await mkLive().analyze(MINT);
    expect(d.risk).not.toBeNull();
  });
  it("GET / html renders picks quick buttons, v0.3.2 visual terminal, SVG chart, and compare controls", async () => {
    const html = await (await handleWeb(new Request("https://w.test/"), { sentinel: mk(), x402: { payTo: "", priceUsdc: 0.02 } })).text();
    expect(html).toContain('id="picks"');
    expect(html).toContain("renderPicks");
    expect(html).toContain("slice(0,6)");
    expect(html).toContain("Scan Live Solana Pools");
    expect(html).toContain("Demo: RUGGY vs SOLID Compare");
    expect(html).toContain("Inspect x402 402 Challenge");
    expect(html).toContain("buildSlippageSvg");
    expect(html).toContain("Compare Selected");
    expect(html).toContain("Copy Memo v2 JSON");
    expect(html).toContain("Copy MCP Config");
    expect(html).toContain("Raw JSON + Markdown");
    expect(html).not.toMatch(/<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["']https?:\/\//i);
    expect(html).toContain("https://glama.ai/mcp/connectors/io.github.xgbtxy/coingecko-longtail-agent");
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    // Compile-check inline browser JS to guarantee zero syntax/escaping errors
    expect(() => new Function(scriptMatch![1])).not.toThrow();
  });
});

describe("v0.3.2 compare matrix, /compare route, /llms.txt, and x402scan openapi", () => {
  it("Sentinel.compare ranks solid > wash > rug and flags unsafe cohorts", async () => {
    const c = await mkJ().compare([FIXTURE_MINTS.rug, FIXTURE_MINTS.wash, FIXTURE_MINTS.solid]);
    expect(c.attribution).toBe(ATTRIBUTION);
    expect(c.count).toBe(3);
    expect(c.matrix.map((r) => r.mint)).toEqual([FIXTURE_MINTS.solid, FIXTURE_MINTS.wash, FIXTURE_MINTS.rug]);
    expect(c.matrix[0].rank).toBe(1);
    expect(c.matrix[0].maxSafeExitUsd).toBe(10000);
    expect(c.matrix[1].maxSafeExitUsd).toBe(500);
    expect(c.matrix[1].paperVsRealRatio).toBeCloseTo(7.5, 1);
    expect(c.matrix[2].maxSafeExitUsd).toBe(0);
    expect(c.recommendedPick.safe).toBe(true);
    expect(c.recommendedPick.mint).toBe(FIXTURE_MINTS.solid);
    expect(c.highestRiskWarning.mint).toBe(FIXTURE_MINTS.rug);
    expect(c.markdown).toContain("Data by CoinGecko API");

    const unsafeOnly = await mkJ().compare([FIXTURE_MINTS.rug, FIXTURE_MINTS.wash]);
    expect(unsafeOnly.recommendedPick.safe).toBe(false);
    expect(unsafeOnly.recommendedPick.summary).toContain("NO SAFE PICK");

    await expect(mkJ().compare([FIXTURE_MINTS.solid])).rejects.toThrow(/2 and 5/);
    await expect(mkJ().compare(["a", "b", "c", "d", "e", "f"])).rejects.toThrow(/2 and 5/);
  });

  it("GET /compare validates q and supports ?demo=1", async () => {
    const opts = { sentinel: mk(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const bad1 = await handleWeb(new Request(`https://w.test/compare?q=${FIXTURE_MINTS.solid}`), opts);
    expect(bad1.status).toBe(400);
    const bad6 = await handleWeb(new Request("https://w.test/compare?q=a,b,c,d,e,f"), opts);
    expect(bad6.status).toBe(400);

    const ok = await handleWeb(new Request(`https://w.test/compare?q=${FIXTURE_MINTS.rug},${FIXTURE_MINTS.solid}&demo=1`), opts);
    expect(ok.status).toBe(200);
    const body: any = await ok.json();
    expect(body.attribution).toBe(ATTRIBUTION);
    expect(body.count).toBe(2);
    expect(body.matrix[0].mint).toBe(FIXTURE_MINTS.solid);
    expect(body.matrix[0].maxSafeExitUsd).toBe(10000);
    expect(body.matrix[1].mint).toBe(FIXTURE_MINTS.rug);
    expect(body.recommendedPick.safe).toBe(true);
  });

  it("GET /llms.txt documents endpoints, MCP tools, x402 Solana USDC, and attribution", async () => {
    const r = await handleWeb(new Request("https://w.test/llms.txt"), {
      sentinel: mk(), x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02 },
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/plain");
    const txt = await r.text();
    expect(txt).toContain("v0.5.1");
    expect(txt).toContain("/api/actions/price-check");
    expect(txt).toContain("Data by CoinGecko API");
    expect(txt).toContain("/why-moved?q=");
    expect(txt).toContain("explain_price_move");
    expect(txt).toContain("/price-check?q=");
    expect(txt).toContain("check_swap_quote");
    expect(txt).toContain("/actions.json");
    expect(txt).toContain("/compare?q=");
    expect(txt).toContain("compare_longtail_tokens");
    expect(txt).toContain(SOLANA_MAINNET);
    expect(txt).toContain(SOLANA_USDC_MINT);
  });

  it("GET /openapi.json & /.well-known/x402 reflect v0.3.2 and x402scan compliance", async () => {
    const opts = { sentinel: mk(), x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02 } };
    const oa: any = await (await handleWeb(new Request("https://w.test/openapi.json"), opts)).json();
    expect(oa.info.version).toBe("0.5.1");
    expect(oa.info["x-guidance"]).toContain("/api/actions/price-check");
    expect(oa.paths["/api/actions/price-check"].get.security).toEqual([]);
    expect(oa.info["x-guidance"]).toContain("/premium/analyze");
    expect(oa.info["x-guidance"]).toContain("/mcp");
    expect(oa.paths["/why-moved"].get.security).toEqual([]);
    expect(oa.paths["/price-check"].get.security).toEqual([]);
    expect(oa.paths["/actions.json"].get.security).toEqual([]);
    expect(oa.paths["/compare"].get.security).toEqual([]);
    expect(oa.paths["/compare"].get.responses["200"].content["application/json"].schema.required).toEqual(
      expect.arrayContaining(["attribution", "count", "matrix", "recommendedPick", "highestRiskWarning"]),
    );
    expect(oa.paths["/premium/analyze"].get["x-payment-info"].price.amount).toBe("0.020000");

    const wk: any = await (await handleWeb(new Request("https://w.test/.well-known/x402"), opts)).json();
    expect(wk.version).toBe("0.5.1");
    expect(wk.mcpEndpoint).toBe("/mcp");
    expect(wk.mcpUrl).toBe("https://w.test/mcp");
    expect(wk.facilitator).toBe("https://x402.org/facilitator");
    expect(wk.endpoints.freeWhyMoved).toContain("/why-moved");
    expect(wk.endpoints.freePriceCheck).toContain("/price-check");
    expect(wk.endpoints.solanaActionsManifest).toBe("/actions.json");
    expect(wk.resources).toEqual(["https://w.test/premium/analyze"]);
    expect(wk.endpoints.freeCompare).toContain("/compare");
    expect(wk.endpoints.llmsTxt).toBe("/llms.txt");
    expect(wk.endpoints.premiumDossier).toBe("/premium/analyze?q=<mint>");
  });

  it("GET /analyze?demo=1 exposes 3-tier exit probes, paperVsRealRatio, and Memo v2 attestation for visual UI", async () => {
    const opts = { sentinel: mk(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const r = await handleWeb(new Request(`https://w.test/analyze?q=${FIXTURE_MINTS.wash}&demo=1`), opts);
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j.mode).toBe("free");
    expect(j.markdown).toBeUndefined();
    expect(j.maxSafeExitUsd).toBe(500);
    expect(j.paperVsRealRatio).toBeCloseTo(7.5, 1);
    expect(j.exitLiquidity.probes).toHaveLength(3);
    expect(j.attestation.instruction.programId).toBe(MEMO_PROGRAM_ID);
    expect(j.attestation.instruction.keys).toEqual([]);
  });
});

describe("v0.3.2 Glama A-grade MCP protocol, x402 resources, backlink & boundary hardening", () => {
  const opts = () => ({
    sentinel: mk(),
    demoSentinel: mkJ(),
    x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02, devMode: true },
  });
  const mcpPost = (body: string, o = opts()) =>
    handleWeb(new Request("https://w.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body }), o);

  it("returns HTTP 202 with empty body for notifications/initialized and arbitrary notifications/* without id", async () => {
    const n1 = await mcpPost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(n1.status).toBe(202);
    expect(await n1.text()).toBe("");

    const n2 = await mcpPost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }));
    expect(n2.status).toBe(202);
    expect(await n2.text()).toBe("");

    const n3 = await mcpPost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } }));
    expect(n3.status).toBe(202);
    expect(await n3.text()).toBe("");
  });

  it("supports ping, resources/list, prompts/list, and initialize protocolVersion negotiation", async () => {
    const o = opts();
    const ping = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "ping" }), o)).json();
    expect(ping).toEqual({ jsonrpc: "2.0", id: 10, result: {} });

    const resList = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 11, method: "resources/list" }), o)).json();
    expect(resList).toEqual({ jsonrpc: "2.0", id: 11, result: { resources: [] } });

    const prList = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 12, method: "prompts/list" }), o)).json();
    expect(prList).toEqual({ jsonrpc: "2.0", id: 12, result: { prompts: [] } });

    const init2503 = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 13, method: "initialize", params: { protocolVersion: "2025-03-26" } }), o)).json();
    expect(init2503.result.protocolVersion).toBe("2025-03-26");
    expect(init2503.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(init2503.result.serverInfo.version).toBe("0.5.1");

    const init2511 = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 14, method: "initialize", params: { protocolVersion: "2025-11-25" } }), o)).json();
    expect(init2511.result.protocolVersion).toBe("2025-11-25");

    const unknownMethod = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 15, method: "unknown/method" }), o)).json();
    expect(unknownMethod.error.code).toBe(-32601);
  });

  it("returns JSON-RPC -32700 Parse error on invalid JSON (never HTTP 500) and -32600 on invalid requests", async () => {
    const badJson = await mcpPost("{broken json");
    expect(badJson.status).toBe(400);
    const badBody = await badJson.json();
    expect(badBody).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });

    const emptyBody = await mcpPost("");
    expect(emptyBody.status).toBe(400);
    expect((await emptyBody.json()).error.code).toBe(-32700);

    const arrBody = await mcpPost("[]");
    expect(arrBody.status).toBe(400);
    expect((await arrBody.json()).error.code).toBe(-32600);

    const noMethod = await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 1 }));
    expect(noMethod.status).toBe(400);
    expect((await noMethod.json()).error.code).toBe(-32600);

    const getMcp = await handleWeb(new Request("https://w.test/mcp", { method: "GET" }), opts());
    expect(getMcp.status).toBe(405);
    expect(getMcp.headers.get("allow")).toContain("POST");
  });

  it("exposes title, Glama-grade schema bounds, and standard read-only annotations on all 5 MCP tools", async () => {
    const res = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 20, method: "tools/list" }))).json();
    expect(res.result.tools).toHaveLength(5);
    for (const t of res.result.tools) {
      expect(t.title).toBeTruthy();
      expect(t.description).toContain("Data by CoinGecko API");
      expect(t.description).not.toMatch(/^Free\b/i);
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
    }
    const scanTool = res.result.tools.find((t: any) => t.name === "scan_longtail");
    expect(scanTool.inputSchema.properties.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 50, default: 10 });
  });

  it("enforces 405 on POST /premium/analyze, 402-before-validation without header, and validates q before facilitator verify when header present", async () => {
    let verifyCalls = 0;
    const o = {
      sentinel: mk(),
      demoSentinel: mkJ(),
      x402: {
        payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3",
        priceUsdc: 0.02,
        facilitatorUrl: "https://facilitator.test",
        fetchFn: (async () => {
          verifyCalls += 1;
          return new Response(JSON.stringify({ isValid: true }), { status: 200 });
        }) as typeof fetch,
      },
    };
    const wk: any = await (await handleWeb(new Request("https://example.workers.dev/.well-known/x402"), o)).json();
    expect(wk.resources).toEqual(["https://example.workers.dev/premium/analyze"]);
    expect(wk.endpoints).toMatchObject({
      freeScan: "/scan",
      freeAnalyze: "/analyze?q=<mint>",
      freeCompare: "/compare?q=<mint1>,<mint2>",
      premiumDossier: "/premium/analyze?q=<mint>",
      mcp: "/mcp",
    });

    // POST to GET-only routes must return 405 with Allow header (so x402-endpoint-auditor falls back to GET)
    const postPrem = await handleWeb(new Request("https://example.workers.dev/premium/analyze", { method: "POST" }), o);
    expect(postPrem.status).toBe(405);
    expect(postPrem.headers.get("allow")).toContain("GET");
    expect((await handleWeb(new Request("https://example.workers.dev/scan", { method: "POST" }), o)).status).toBe(405);

    // Unpaid probe without ?q= returns 402 immediately with zero facilitator call
    const unpaidNoQ = await handleWeb(new Request("https://example.workers.dev/premium/analyze"), o);
    expect(unpaidNoQ.status).toBe(402);
    expect(unpaidNoQ.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
    expect(verifyCalls).toBe(0);

    // Paid header without ?q= returns 400 BEFORE calling external facilitator /verify
    const paidNoQ = await handleWeb(
      new Request("https://example.workers.dev/premium/analyze", { headers: { "x-payment": "signed-token" } }),
      o,
    );
    expect(paidNoQ.status).toBe(400);
    expect(verifyCalls).toBe(0);
  });

  it("includes exact Glama connector backlink in GET / HTML footer", async () => {
    const html = await (await handleWeb(new Request("https://w.test/"), opts())).text();
    expect(html).toContain('<a href="https://glama.ai/mcp/connectors/io.github.xgbtxy/coingecko-longtail-agent"');
    expect(html).toContain("Glama MCP Connector");
    expect(html).toContain("Data by CoinGecko API");
  });

  it("handles boundary inputs gracefully without HTTP 500 across HTTP, MCP, and Jupiter", async () => {
    const o = opts();
    // Empty / whitespace / overly long / control char queries return 400
    expect((await handleWeb(new Request("https://w.test/analyze?q=%20%20%20"), o)).status).toBe(400);
    expect((await handleWeb(new Request(`https://w.test/analyze?q=${"a".repeat(200)}`), o)).status).toBe(400);
    expect((await handleWeb(new Request("https://w.test/analyze?q=abc%00def"), o)).status).toBe(400);
    // Unknown query returns 404 (not 500)
    expect((await handleWeb(new Request("https://w.test/analyze?q=totally_unknown_token_xyz"), o)).status).toBe(404);
    // Invalid / out-of-range scan limits clamp cleanly
    expect((await handleWeb(new Request("https://w.test/scan?limit=notanumber"), o)).status).toBe(200);
    expect((await handleWeb(new Request("https://w.test/scan?limit=-5"), o)).status).toBe(200);
    expect((await handleWeb(new Request("https://w.test/scan?limit=99999"), o)).status).toBe(200);
    // MCP tools/call with empty target returns -32602; unknown query returns MCP isError: true
    const emptyArg = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "analyze_token", arguments: { target: "   " } } }), o)).json();
    expect(emptyArg.error.code).toBe(-32602);
    const missingPool = await (await mcpPost(JSON.stringify({ jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "analyze_token", arguments: { target: "zzzzzz" } } }), o)).json();
    expect(missingPool.result.isError).toBe(true);
    expect(missingPool.result.content[0].text).toContain("Data by CoinGecko API");
    // Jupiter extreme price / huge decimals never throws
    const jup = new JupiterClient({ fetchFn: (async () => new Response("{}", { status: 400 })) as typeof fetch });
    const extreme = await jup.simulateExit(FIXTURE_MINTS.solid, 999, 1e-308);
    expect(extreme.probes).toHaveLength(3);
    expect(extreme.probes.every((p) => !p.route && p.error === "invalid swap amount")).toBe(true);
  });
});

describe("v0.3.2 hotfix: CoinGecko 429 -> DexScreener Solana fallback, edge cache, MCP provenance, and x402 verify+settle", () => {
  const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const SOL_MINT = "So11111111111111111111111111111111111111112";

  const dexPairs = {
    bonk: {
      chainId: "solana",
      dexId: "orca",
      pairAddress: "BonkPool11111111111111111111111111111111111",
      baseToken: { address: BONK_MINT, name: "Bonk", symbol: "BONK" },
      quoteToken: { address: SOL_MINT, name: "Wrapped SOL", symbol: "SOL" },
      priceUsd: "0.000025",
      txns: { h24: { buys: 4100, sells: 3900 } },
      volume: { h24: 1_250_000 },
      priceChange: { h1: 1.2, h24: 6.4 },
      liquidity: { usd: 850_000 },
      fdv: 2_100_000_000,
      marketCap: 1_900_000_000,
      pairCreatedAt: Date.parse("2023-01-01T00:00:00Z"),
    },
    jup: {
      chainId: "solana",
      dexId: "meteora",
      pairAddress: "JupPool111111111111111111111111111111111111",
      baseToken: { address: JUP_MINT, name: "Jupiter", symbol: "JUP" },
      quoteToken: { address: SOL_MINT, name: "Wrapped SOL", symbol: "SOL" },
      priceUsd: "0.85",
      txns: { h24: { buys: 2100, sells: 1900 } },
      volume: { h24: 3_400_000 },
      priceChange: { h1: 0.5, h24: 3.2 },
      liquidity: { usd: 2_100_000 },
      fdv: 8_500_000_000,
      marketCap: 1_200_000_000,
      pairCreatedAt: Date.parse("2024-01-31T00:00:00Z"),
    },
    sol: {
      chainId: "solana",
      dexId: "orca",
      pairAddress: "SolPool111111111111111111111111111111111111",
      baseToken: { address: SOL_MINT, name: "Wrapped SOL", symbol: "SOL" },
      quoteToken: { address: SOLANA_USDC_MINT, name: "USD Coin", symbol: "USDC" },
      priceUsd: "180.50",
      txns: { h24: { buys: 42000, sells: 41000 } },
      volume: { h24: 62_000_000 },
      priceChange: { h1: 0.3, h24: 2.1 },
      liquidity: { usd: 15_000_000 },
      pairCreatedAt: Date.parse("2023-06-30T00:00:00Z"),
    },
    ethJunk: {
      chainId: "ethereum",
      dexId: "uniswap",
      pairAddress: "0xEthPair",
      baseToken: { address: "0xEthBonk", name: "Bonk", symbol: "BONK" },
      quoteToken: { address: "0xWeth", name: "WETH", symbol: "WETH" },
      priceUsd: "999",
      liquidity: { usd: 999_999_999 },
      volume: { h24: 999_999_999 },
    },
  };

  function make429WithDexFetch(): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("api.coingecko.com") || u.includes("api.geckoterminal.com")) {
        return new Response("rate limited", { status: 429 });
      }
      if (u.includes("api.dexscreener.com/token-boosts/latest/v1")) {
        return new Response(JSON.stringify([
          { chainId: "ethereum", tokenAddress: "0xEthToken" },
          { chainId: "solana", tokenAddress: BONK_MINT },
        ]), { status: 200 });
      }
      if (u.includes("api.dexscreener.com/token-boosts/top/v1")) {
        return new Response(JSON.stringify([
          { chainId: "solana", tokenAddress: JUP_MINT },
        ]), { status: 200 });
      }
      if (u.includes("api.dexscreener.com/tokens/v1/solana/")) {
        const list = [];
        if (u.includes(BONK_MINT)) list.push(dexPairs.bonk, dexPairs.ethJunk);
        if (u.includes(JUP_MINT)) list.push(dexPairs.jup);
        return new Response(JSON.stringify(list), { status: 200 });
      }
      if (u.includes(`api.dexscreener.com/latest/dex/tokens/${BONK_MINT}`)) {
        return new Response(JSON.stringify({ pairs: [dexPairs.ethJunk, dexPairs.bonk] }), { status: 200 });
      }
      if (u.includes(`api.dexscreener.com/latest/dex/tokens/${JUP_MINT}`)) {
        return new Response(JSON.stringify({ pairs: [dexPairs.jup] }), { status: 200 });
      }
      if (u.includes(`api.dexscreener.com/latest/dex/tokens/${SOL_MINT}`)) {
        return new Response(JSON.stringify({ pairs: [dexPairs.sol, dexPairs.bonk] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  }

  const liveJupFetch = jupiterFixtureFetch({
    [BONK_MINT]: { priceUsd: 0.000025, liquidityUsd: 850_000 },
    [JUP_MINT]: { priceUsd: 0.85, liquidityUsd: 2_100_000 },
    [SOL_MINT]: { priceUsd: 180.5, liquidityUsd: 15_000_000 },
  });

  it("parseDexScreenerPair strictly filters chainId === 'solana'", () => {
    expect(parseDexScreenerPair(dexPairs.ethJunk)).toBeNull();
    const bonk = parseDexScreenerPair(dexPairs.bonk);
    expect(bonk?.mint).toBe(BONK_MINT);
    expect(bonk?.name).toBe("BONK / SOL");
    expect(bonk?.liquidityUsd).toBe(850_000);
    expect(bonk?.buys24h).toBe(4100);
  });

  it("CoinGecko 429 automatically falls back to live DexScreener Solana + Jupiter for /scan, /analyze BONK & JUP, /compare SOL,JUP, and MCP (preserving dataSource & fallbackNotice)", async () => {
    const cg = new CoinGeckoClient({ fetchFn: make429WithDexFetch(), cacheTtlMs: 60_000 });
    const liveSentinel = new Sentinel({
      cg,
      rpc: new SolanaRpc(undefined, (async () => new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000000000", mintAuthority: null, freezeAuthority: null } } } } },
      }))) as typeof fetch),
      jupiter: new JupiterClient({ fetchFn: liveJupFetch }),
    });
    const o = { sentinel: liveSentinel, demoSentinel: mkJ(), x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02 } };

    // /scan returns real Solana pools from DexScreener (NOT 3 offline fixtures)
    const scanRes = await handleWeb(new Request("https://w.test/scan?limit=5"), o);
    expect(scanRes.status).toBe(200);
    const scanJson: any = await scanRes.json();
    expect(scanJson.dataSource).toBe("dexscreener-solana-fallback");
    expect(scanJson.fallbackNotice).toContain("429");
    expect(scanJson.results.map((r: any) => r.mint)).toEqual(expect.arrayContaining([BONK_MINT, JUP_MINT]));
    expect(scanJson.results.map((r: any) => r.mint)).not.toContain(FIXTURE_MINTS.rug);

    // /analyze?q=BONK returns real non-empty price, liquidity, risk score, and exit curve (never 404 or UNKNOWN)
    const bonkRes = await handleWeb(new Request("https://w.test/analyze?q=BONK"), o);
    expect(bonkRes.status).toBe(200);
    const bonk: any = await bonkRes.json();
    expect(bonk.mint).toBe(BONK_MINT);
    expect(bonk.priceUsd).toBeGreaterThan(0);
    expect(bonk.liquidityUsd).toBe(850_000);
    expect(bonk.riskScore).not.toBeNull();
    expect(bonk.level).not.toBeNull();
    expect(bonk.verdict).not.toMatch(/UNKNOWN/);
    expect(bonk.dataSource).toBe("dexscreener-solana-fallback");
    expect(bonk.fallbackNotice).toBeTruthy();

    // /analyze?q=JUP returns real JUP data
    const jupRes = await handleWeb(new Request("https://w.test/analyze?q=JUP"), o);
    expect(jupRes.status).toBe(200);
    const jup: any = await jupRes.json();
    expect(jup.mint).toBe(JUP_MINT);
    expect(jup.priceUsd).toBe(0.85);
    expect(jup.riskScore).not.toBeNull();
    expect(jup.dataSource).toBe("dexscreener-solana-fallback");

    // /compare?q=SOL,JUP returns real SOL & JUP (filters baseToken === SOL_MINT, not BONK/SOL!)
    const cmpRes = await handleWeb(new Request("https://w.test/compare?q=SOL,JUP"), o);
    expect(cmpRes.status).toBe(200);
    const cmp: any = await cmpRes.json();
    expect(cmp.count).toBe(2);
    expect(cmp.dataSource).toBe("dexscreener-solana-fallback");
    expect(cmp.fallbackNotice).toBeTruthy();
    expect(cmp.matrix.map((r: any) => r.mint)).toEqual(expect.arrayContaining([SOL_MINT, JUP_MINT]));
    for (const row of cmp.matrix) {
      expect(row.priceUsd).toBeGreaterThan(0);
      expect(row.riskScore).not.toBeNull();
      expect(row.level).not.toBeNull();
    }

    // POST /mcp analyze_token("BONK") preserves dataSource and non-empty fallbackNotice in freeView()
    const mcpRes = await handleWeb(new Request("https://w.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "analyze_token", arguments: { target: "BONK" } } }),
    }), o);
    expect(mcpRes.status).toBe(200);
    const mcpJson: any = await mcpRes.json();
    const toolOut = JSON.parse(mcpJson.result.content[0].text);
    expect(toolOut.mint).toBe(BONK_MINT);
    expect(toolOut.priceUsd).toBeGreaterThan(0);
    expect(toolOut.dataSource).toBe("dexscreener-solana-fallback");
    expect(toolOut.fallbackNotice).toBeTruthy();
  });

  it("never overwrites real mints/queries with 3-coin offline fixture when ALL live upstreams fail (returns 503 instead of fake 404/UNKNOWN)", async () => {
    const allDown = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: (async () => new Response("limit", { status: 429 })) as typeof fetch }),
      rpc: new SolanaRpc(undefined, fixtureFetch),
    });
    const o = { sentinel: allDown, demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };

    const bonkDown = await handleWeb(new Request("https://w.test/analyze?q=BONK"), o);
    expect(bonkDown.status).toBe(503);
    const bonkBody: any = await bonkDown.json();
    expect(bonkBody.dataSource).toBe("unavailable");
    expect(bonkBody.verdict).toBeUndefined();

    const mintDown = await handleWeb(new Request(`https://w.test/analyze?q=${BONK_MINT}`), o);
    expect(mintDown.status).toBe(503);
    const mintBody: any = await mintDown.json();
    expect(mintBody.dataSource).toBe("unavailable");

    // Explicit ?demo=1 still works deterministically
    const explicitDemo = await handleWeb(new Request(`https://w.test/analyze?q=${FIXTURE_MINTS.rug}&demo=1`), o);
    expect(explicitDemo.status).toBe(200);
    const demoBody: any = await explicitDemo.json();
    expect(demoBody.level).toBe("CRITICAL");
  });

  it("uses Cloudflare Workers caches.default 60s edge cache to prevent duplicate upstream fetches", async () => {
    const store = new Map<string, Response>();
    const prevCaches = (globalThis as any).caches;
    (globalThis as any).caches = {
      default: {
        match: async (k: string) => store.get(k)?.clone(),
        put: async (k: string, r: Response) => { store.set(k, r.clone()); },
      },
    };
    try {
      let fetchCount = 0;
      const countingFetch = (async (input: RequestInfo | URL) => {
        fetchCount += 1;
        return make429WithDexFetch()(input);
      }) as typeof fetch;

      // First isolate populates caches.default
      const cg1 = new CoinGeckoClient({ fetchFn: countingFetch, cacheTtlMs: 60_000, edgeCache: true });
      const first = await cg1.tokenPoolsMeta(BONK_MINT);
      expect(first.dataSource).toBe("dexscreener-solana-fallback");
      expect(first.pools[0].mint).toBe(BONK_MINT);
      const callsAfterFirst = fetchCount;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Fresh isolate (empty in-memory Map) reads directly from caches.default with 0 upstream calls
      const cg2 = new CoinGeckoClient({ fetchFn: countingFetch, cacheTtlMs: 60_000, edgeCache: true });
      const second = await cg2.tokenPoolsMeta(BONK_MINT);
      expect(second.dataSource).toBe("dexscreener-solana-fallback");
      expect(second.fallbackNotice).toBeTruthy();
      expect(second.pools[0].mint).toBe(BONK_MINT);
      expect(fetchCount).toBe(callsAfterFirst);
    } finally {
      if (prevCaches === undefined) delete (globalThis as any).caches;
      else (globalThis as any).caches = prevCaches;
    }
  });

  it("x402 facilitator executes verify -> settle flow, emits Base64 PAYMENT-RESPONSE on success, and fails closed on settlement rejection", async () => {
    const cfg = {
      payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3",
      priceUsdc: 0.02,
      resource: "https://w.test/premium/analyze?q=" + FIXTURE_MINTS.rug,
      facilitatorUrl: "https://facilitator.test",
    };

    // 1. Happy path: /verify -> /settle -> 200 + PAYMENT-RESPONSE
    const calls: string[] = [];
    const okFac = (async (url: RequestInfo | URL) => {
      const s = String(url);
      calls.push(new URL(s).pathname);
      if (s.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer: "PayerPubkey111" }), { status: 200 });
      if (s.endsWith("/settle")) {
        return new Response(JSON.stringify({
          success: true,
          transaction: "5xSolanaTxSignatureMock123",
          network: SOLANA_MAINNET,
          payer: "PayerPubkey111",
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const direct = await verifyAndSettlePayment(btoa(JSON.stringify({ payload: "signed" })), { ...cfg, fetchFn: okFac });
    expect(direct.ok).toBe(true);
    expect(calls).toEqual(["/verify", "/settle"]);

    calls.length = 0;
    const paidRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.rug}`, {
        headers: { "PAYMENT-SIGNATURE": btoa(JSON.stringify({ payload: "signed" })) },
      }),
      { sentinel: mkJ(), x402: { payTo: cfg.payTo, priceUsdc: 0.02, facilitatorUrl: cfg.facilitatorUrl, fetchFn: okFac } },
    );
    expect(paidRes.status).toBe(200);
    expect(calls).toEqual(["/verify", "/settle"]);
    const payRespHdr = paidRes.headers.get("PAYMENT-RESPONSE");
    expect(payRespHdr).toBeTruthy();
    const receipt = JSON.parse(atob(payRespHdr!));
    expect(receipt).toMatchObject({ success: true, transaction: "5xSolanaTxSignatureMock123", network: SOLANA_MAINNET, payer: "PayerPubkey111" });
    const paidBody: any = await paidRes.json();
    expect(paidBody.mode).toBe("premium");
    expect(paidBody.markdown).toContain("Data by CoinGecko API");

    // 2. Fail-closed: /verify passes, /settle rejects -> HTTP 402, NO premium dossier, NO PAYMENT-RESPONSE
    const failCalls: string[] = [];
    const settleFailFac = (async (url: RequestInfo | URL) => {
      const s = String(url);
      failCalls.push(new URL(s).pathname);
      if (s.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true }), { status: 200 });
      return new Response(JSON.stringify({ success: false, errorReason: "insufficient_funds" }), { status: 200 });
    }) as typeof fetch;

    const failRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.rug}`, {
        headers: { "PAYMENT-SIGNATURE": btoa(JSON.stringify({ payload: "signed" })) },
      }),
      { sentinel: mkJ(), x402: { payTo: cfg.payTo, priceUsdc: 0.02, facilitatorUrl: cfg.facilitatorUrl, fetchFn: settleFailFac } },
    );
    expect(failRes.status).toBe(402);
    expect(failCalls).toEqual(["/verify", "/settle"]);
    expect(failRes.headers.get("PAYMENT-RESPONSE")).toBeNull();
    const failBody: any = await failRes.json();
    expect(failBody.error).toBe("payment settlement failed");
    expect(failBody.settlementError).toContain("insufficient_funds");
    expect(failBody.markdown).toBeUndefined();
    expect(failBody.premium).toBeUndefined();

    // 3. Fail-closed: /settle HTTP 500 -> settlePayment returns ok: false
    const settle500 = await settlePayment("tok", {
      ...cfg,
      fetchFn: (async () => new Response("boom", { status: 500 })) as typeof fetch,
    });
    expect(settle500.ok).toBe(false);

    // 4. /verify fails -> /settle is NEVER called
    const verifyFailCalls: string[] = [];
    const verifyFailFac = (async (url: RequestInfo | URL) => {
      verifyFailCalls.push(new URL(String(url)).pathname);
      return new Response(JSON.stringify({ isValid: false }), { status: 200 });
    }) as typeof fetch;
    const vFailRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.rug}`, {
        headers: { "x-payment": "bad-sig" },
      }),
      { sentinel: mkJ(), x402: { payTo: cfg.payTo, priceUsdc: 0.02, facilitatorUrl: cfg.facilitatorUrl, fetchFn: verifyFailFac } },
    );
    expect(vFailRes.status).toBe(402);
    expect(verifyFailCalls).toEqual(["/verify"]);
  });

  it("SUBMISSION.md and package.json fixture mints are exact 40-char FIXTURE_MINTS matches", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const submission = fs.readFileSync(path.join(root, "SUBMISSION.md"), "utf8");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const mint of Object.values(FIXTURE_MINTS)) {
      expect(mint).toHaveLength(40);
      expect(submission).toContain(mint);
    }
    expect(submission).not.toMatch(/FixtureMint1{25,}/);
    expect(pkg.scripts.demo).toContain(FIXTURE_MINTS.rug);
  });

  it("SolanaRpc fails over from primary 429 to backup RPC and Sentinel refuses guessed decimals", async () => {
    const seenUrls: string[] = [];
    const failoverFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("primary-rpc.test")) {
        return new Response("rate limited", { status: 429 });
      }
      const req = JSON.parse(String(init?.body ?? "{}"));
      if (req.method === "getAccountInfo") {
        return new Response(JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: { data: { parsed: { type: "mint", info: { decimals: 8, supply: "1000000000", mintAuthority: "Auth111111111111111111111111111111111111111", freezeAuthority: null } } } } },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
    }) as typeof fetch;

    const rpc = new SolanaRpc(["https://primary-rpc.test", "https://backup-rpc.test"], failoverFetch);
    const info = await rpc.getMintInfo(FIXTURE_MINTS.solid);
    expect(info.exists).toBe(true);
    expect(info.decimals).toBe(8);
    expect(info.mintAuthority).toBe("Auth111111111111111111111111111111111111111");
    expect(seenUrls.some((u) => u.includes("primary-rpc.test"))).toBe(true);
    expect(seenUrls.some((u) => u.includes("backup-rpc.test"))).toBe(true);

    // Unknown mint when RPC fails must mark exitLiquidity unavailable instead of guessing 6 decimals
    const unknownMint = "UnknMint11111111111111111111111111111111111";
    const cgMock = (async () => new Response(JSON.stringify({
      data: [{
        attributes: {
          address: "Pool111",
          name: "UNK / USDC",
          base_token_price_usd: "800",
          fdv_usd: "1000000",
          reserve_in_usd: "2000000",
          volume_usd: { h24: "500000" },
          transactions: { h24: { buys: 100, sells: 90, buyers: 50, sellers: 45 } },
          price_change_percentage: { h24: "5", h1: "1" },
          pool_created_at: "2025-01-01T00:00:00Z",
        },
        relationships: { base_token: { data: { id: `solana_${unknownMint}` } } },
      }],
    }), { status: 200 })) as typeof fetch;
    let jupCalled = false;
    const sentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: cgMock }),
      rpc: new SolanaRpc("http://down.test", (async () => { throw new Error("rpc down"); }) as typeof fetch),
      jupiter: new JupiterClient({ fetchFn: (async () => { jupCalled = true; return new Response("{}", { status: 200 }); }) as typeof fetch }),
    });
    const dossier = await sentinel.analyze(unknownMint);
    expect(jupCalled).toBe(false);
    expect(dossier.exitLiquidity?.status).toBe("unavailable");
    expect(dossier.exitLiquidity?.worstSlippagePct).toBeNull();
    expect(dossier.risk?.flags.map((f) => f.code)).not.toContain("EXIT_SLIPPAGE");
  });
});

describe("v0.4.0 CoinGecko Pro TokenIntel, OHLCV Why-It-Moved, Swap Forensics & Grounded Citations", () => {
  it("normalizes TokenIntel edge cases (null gt_score, tri-state is_honeypot, string distributions, launchpad)", () => {
    expect(normalizeHoneypot(true)).toBe("yes");
    expect(normalizeHoneypot("YES")).toBe("yes");
    expect(normalizeHoneypot(false)).toBe("no");
    expect(normalizeHoneypot("no")).toBe("no");
    expect(normalizeHoneypot("unknown")).toBe("unknown");
    expect(normalizeHoneypot(null)).toBe("unknown");

    const parsed = parseTokenIntel("MintA", {
      data: {
        attributes: {
          gt_score: null,
          gt_verified: false,
          is_honeypot: "unknown",
          developer_holding_percentage: "17.25",
          holders: { count: 512, distribution_percentage: { top_10: "48.5", rest: "51.5" } },
          websites: ["https://a.example", ""],
          launchpad_details: { completed: true, graduation_percentage: 100, migrated_destination_pool_address: "PoolDest" },
        },
      },
    });
    expect(parsed?.gtScore).toBeNull();
    expect(parsed?.isHoneypot).toBe("unknown");
    expect(parsed?.developerHoldingPct).toBeCloseTo(17.25, 2);
    expect(parsed?.holdersTop10Pct).toBeCloseTo(48.5, 1);
    expect(parsed?.websites).toEqual(["https://a.example"]);
    expect(parsed?.launchpad).toEqual({ completed: true, graduationPct: 100, migratedPool: "PoolDest" });
    expect(parseTokenIntel("MintA", { data: [] })).toBeNull();
  });

  it("sorts & deduplicates OHLCV candles and guards divide-by-zero in synthesizeWhyItMoved", () => {
    const candles = parseOhlcvCandles({
      data: {
        attributes: {
          ohlcv_list: [
            [2000, 0, 0.5, 0, 0.4, 0],
            [1000, 0, 0.2, 0, 0.1, 0],
            [2000, 0, 0.6, 0, 0.5, 0], // duplicate ts keeps last
          ],
        },
      },
    });
    expect(candles).toHaveLength(2);
    expect(candles[0].timestamp).toBe(1000);
    expect(candles[1].close).toBe(0.5);

    const pool = parsePool({
      attributes: { address: "P1", name: "ZERO / SOL", base_token_price_usd: "0.5", reserve_in_usd: "20000", volume_usd: { h24: "1000" }, price_change_percentage: { h1: "2", h24: "10" } },
      relationships: { base_token: { data: { id: "solana_MintZero" } } },
    })!;
    const whyZero = synthesizeWhyItMoved(pool, candles, null, null);
    expect(whyZero.returnWindowPct).toBeNull();
    expect(whyZero.volatilityRangePct).toBeNull();
    expect(whyZero.volumeSurgeRatio).toBeNull();

    const whyEmpty = synthesizeWhyItMoved(pool, [], null, null);
    expect(whyEmpty.regime).toBe("INSUFFICIENT_HISTORY");
    expect(whyEmpty.candlesCount).toBe(0);
  });

  it("detects ping-pong wash wallets, single-wallet dominance, and anomalous swaps in parseTradeForensics", () => {
    const tf = parseTradeForensics({
      data: [
        { attributes: { tx_hash: "tx1", tx_from_address: "Bot1", kind: "buy", volume_in_usd: "5000", is_anomalous: true } },
        { attributes: { tx_hash: "tx2", tx_from_address: "Bot1", kind: "sell", volume_in_usd: "4900", is_anomalous: true } },
        { attributes: { tx_hash: "tx3", tx_from_address: "User2", kind: "buy", volume_in_usd: "100", is_anomalous: false } },
      ],
    });
    expect(tf).not.toBeNull();
    expect(tf!.pingPongWallets).toBe(1);
    expect(tf!.topWalletAddress).toBe("Bot1");
    expect(tf!.topWalletVolumeSharePct).toBeCloseTo(99.0, 1);
    expect(tf!.anomalousTrades).toBe(2);
  });

  it("enriches analyze(), GET /why-moved, and MCP explain_price_move with grounded citations and OHLCV regimes", async () => {
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3", priceUsdc: 0.02 } };
    const whyRes = await handleWeb(new Request(`https://w.test/why-moved?q=${FIXTURE_MINTS.wash}`), opts);
    expect(whyRes.status).toBe(200);
    const whyJson: any = await whyRes.json();
    expect(whyJson.attribution).toBe(ATTRIBUTION);
    expect(whyJson.whyItMoved.regime).toBe("WASH_CHURN_SPIKE");
    expect(whyJson.whyItMoved.volumeSurgeRatio).toBeGreaterThan(2.5);
    expect(whyJson.tradeForensics.pingPongWallets).toBeGreaterThanOrEqual(2);
    expect(whyJson.citations.map((c: { id: string }) => c.id)).toEqual(
      expect.arrayContaining(["CG-POOL-PRICE", "CG-INFO-GTSCORE", "CG-OHLCV-SURGE", "CG-TRADES-PINGPONG", "SOL-RPC-AUTHORITY", "JUP-EXIT-SAFE"]),
    );

    const badWhy = await handleWeb(new Request("https://w.test/why-moved"), opts);
    expect(badWhy.status).toBe(400);
    const postWhy = await handleWeb(new Request("https://w.test/why-moved?q=solid", { method: "POST" }), opts);
    expect(postWhy.status).toBe(405);

    const mcpRes = await handleWeb(
      new Request("https://w.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 77, method: "tools/call", params: { name: "explain_price_move", arguments: { target: FIXTURE_MINTS.rug } } }),
      }),
      opts,
    );
    const mcpBody: any = await mcpRes.json();
    const parsedMcp = JSON.parse(mcpBody.result.content[0].text);
    expect(parsedMcp.tokenIntel.isHoneypot).toBe("yes");
    expect(parsedMcp.citations.length).toBeGreaterThanOrEqual(8);

    const serverJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../server.json"), "utf8"));
    expect(serverJson.version).toBe("0.5.1");
    expect(serverJson.description.length).toBeLessThanOrEqual(100);
  });

  it("degrades gracefully when /info, /ohlcv/hour, and /trades return 429 or 500 without failing dossier", async () => {
    const fn = (async (u: unknown, init?: RequestInit) => {
      const url = String(u);
      if (url.includes("/info") || url.includes("/ohlcv/") || url.includes("/trades")) {
        return new Response("rate limited", { status: 429 });
      }
      return fixtureFetch(u as RequestInfo, init);
    }) as typeof fetch;
    const s = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: fn, dexFallback: false }),
      rpc: new SolanaRpc(undefined, fixtureFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [FIXTURE_MINTS.solid]: { priceUsd: 0.42, liquidityUsd: 2_400_000 } }) }),
    });
    const d = await s.analyze(FIXTURE_MINTS.solid);
    expect(d.tokenIntel).toBeNull();
    expect(d.tradeForensics).toBeNull();
    expect(d.whyItMoved?.regime).toBe("INSUFFICIENT_HISTORY");
    expect(d.risk?.level).toBe("LOW");
    expect(d.citations?.length).toBeGreaterThanOrEqual(5);
  });
});

describe("v0.5.0 CoinGecko Pro Megafilter, Pre-Trade Swap Price-Check Gate & Solana Actions/Blinks v2", () => {
  it("megafilterSolanaPools calls /onchain/pools/megafilter on Pro and falls back to trending+new on public/offline or Pro 429", async () => {
    const seenPro: { url: string; headers: Record<string, string> }[] = [];
    const proFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      seenPro.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string> });
      return fixtureFetch(u, init);
    }) as typeof fetch;

    const proCg = new CoinGeckoClient({ apiKey: "CG_PRO_SECRET_TEST", plan: "pro", fetchFn: proFetch, dexFallback: false });
    const proRes = await proCg.megafilterSolanaPools({
      minReserveUsd: 50_000,
      minVolume24hUsd: 1_000_000,
      sort: "h24_volume_usd_desc",
      limit: 5,
    });
    expect(seenPro).toHaveLength(1);
    expect(seenPro[0].url).toBe(
      "https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana&include=base_token,quote_token,dex&sort=h24_volume_usd_desc&reserve_in_usd_min=50000&h24_volume_usd_min=1000000",
    );
    expect(seenPro[0].headers["x-cg-pro-api-key"]).toBe("CG_PRO_SECRET_TEST");
    expect(proRes.dataSource).toBe("coingecko-pro");
    expect(proRes.endpoint).toContain("/onchain/pools/megafilter?networks=solana");
    // RUGGY ($3,200 reserve, $41K vol) filtered out; WASHY ($2.8M vol, $60K res) sorted ahead of SOLID ($1.5M vol, $2.4M res)
    expect(proRes.pools.map((p) => p.mint)).toEqual([FIXTURE_MINTS.wash, FIXTURE_MINTS.solid]);

    // Pro 429 falls back gracefully to trending_pools + new_pools while keeping minReserveUsd filter
    const pro429Fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (String(u).includes("/pools/megafilter")) return new Response("rate limited", { status: 429 });
      return fixtureFetch(u, init);
    }) as typeof fetch;
    const proFbCg = new CoinGeckoClient({ apiKey: "CG_PRO", plan: "pro", fetchFn: pro429Fetch, dexFallback: false });
    const fbRes = await proFbCg.megafilterSolanaPools({ minReserveUsd: 1_000_000 });
    expect(fbRes.pools.map((p) => p.mint)).toEqual([FIXTURE_MINTS.solid]);
    expect(fbRes.fallbackNotice).toContain("429");

    // Non-Pro / offline fixture mode skips Pro-only URL and filters trending_pools + new_pools directly
    const seenDemo: string[] = [];
    const demoSpy = (async (u: RequestInfo | URL, init?: RequestInit) => {
      seenDemo.push(String(u));
      return fixtureFetch(u, init);
    }) as typeof fetch;
    const offlineCg = new CoinGeckoClient({ fetchFn: demoSpy, defaultDataSource: "offline-fixture", dexFallback: false });
    const offRes = await offlineCg.megafilterSolanaPools({ minReserveUsd: 50_000, limit: 10 });
    expect(seenDemo.some((u) => u.includes("/pools/megafilter"))).toBe(false);
    expect(offRes.dataSource).toBe("offline-fixture");
    expect(offRes.fallbackNotice).toBeUndefined();
    expect(offRes.pools.map((p) => p.mint)).toEqual([FIXTURE_MINTS.solid, FIXTURE_MINTS.wash]);
  });

  it("GET /scan?mode=megafilter and MCP scan_longtail(mode=megafilter) filter & validate arguments", async () => {
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const r = await handleWeb(
      new Request("https://w.test/scan?mode=megafilter&minReserveUsd=50000&minVolume24hUsd=1000000&limit=5&demo=1"),
      opts,
    );
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j.attribution).toBe(ATTRIBUTION);
    expect(j.mode).toBe("megafilter");
    expect(j.filters).toMatchObject({ minReserveUsd: 50000, minVolume24hUsd: 1000000 });
    expect(j.count).toBe(2);
    expect(j.results.map((x: { mint: string }) => x.mint)).toEqual([FIXTURE_MINTS.solid, FIXTURE_MINTS.wash]);
    expect(j.citations[0].id).toBe("CG-SCAN-FEED");

    expect((await handleWeb(new Request("https://w.test/scan?mode=invalid"), opts)).status).toBe(400);
    expect((await handleWeb(new Request("https://w.test/scan?minReserveUsd=-10"), opts)).status).toBe(400);
    expect((await handleWeb(new Request("https://w.test/scan?minVolume24hUsd=abc"), opts)).status).toBe(400);

    // MCP scan_longtail with mode: "megafilter"
    const mcpRes = await handleWeb(
      new Request("https://w.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 501,
          method: "tools/call",
          params: { name: "scan_longtail", arguments: { mode: "megafilter", minReserveUsd: 1_000_000, limit: 5 } },
        }),
      }),
      opts,
    );
    const mcpJson: any = await mcpRes.json();
    const scanOut = JSON.parse(mcpJson.result.content[0].text);
    expect(scanOut.mode).toBe("megafilter");
    expect(scanOut.results).toHaveLength(1);
    expect(scanOut.results[0].mint).toBe(FIXTURE_MINTS.solid);

    const badMcpMode: any = await (
      await handleWeb(
        new Request("https://w.test/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 502,
            method: "tools/call",
            params: { name: "scan_longtail", arguments: { mode: "bogus" } },
          }),
        }),
        opts,
      )
    ).json();
    expect(badMcpMode.error.code).toBe(-32602);
  });

  it("Pre-Trade Swap Price-Check Gate (GET /price-check + 5th MCP tool check_swap_quote) classifies SAFE, WARN, and BLOCK accurately", async () => {
    const s = mkJ();

    // 1. SAFE: SOLID at default $1,000 (clamped) and $2,500 -> <= 150 bps & LOW risk
    const safe1k = await s.checkSwapPrice(FIXTURE_MINTS.solid);
    expect(safe1k.amountUsd).toBe(1000);
    expect(safe1k.verdict).toBe("SAFE");
    expect(safe1k.coingeckoSpotUsd).toBeCloseTo(0.42, 4);
    expect(safe1k.jupiterExecUsd!).toBeGreaterThan(0.419);
    expect(safe1k.gapBps!).toBeLessThanOrEqual(150);
    expect(safe1k.citations.map((c) => c.id)).toEqual(
      expect.arrayContaining(["CG-POOL-PRICE", "JUP-QUOTE-OUT", "JUP-QUOTE-EXEC", "JUP-QUOTE-GAP", "JUP-QUOTE-IMPACT"]),
    );
    expect(safe1k.attestation.instruction.programId).toBe(MEMO_PROGRAM_ID);
    expect(safe1k.attestation.instruction.dataUtf8).toContain(":SAFE:");

    // 2. WARN: SOLID at $50,000 -> 150..500 bps (~400 bps) with clean token profile
    const warn50k = await s.checkSwapPrice(FIXTURE_MINTS.solid, 50_000);
    expect(warn50k.amountUsd).toBe(50_000);
    expect(warn50k.gapBps!).toBeGreaterThan(150);
    expect(warn50k.gapBps!).toBeLessThanOrEqual(500);
    expect(warn50k.verdict).toBe("WARN");

    // 2b. WARN via medium structural risk flags even when execution gap <= 150 bps
    const medMint = "MedRiskToken1111111111111111111111111111";
    const medFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000000000", mintAuthority: null, freezeAuthority: "FreezeKey1111111111111111111111111111111" } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes("/pools")) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "MedPool111",
              name: "MED / SOL",
              base_token_price_usd: "1.00",
              fdv_usd: "1000000",
              reserve_in_usd: "22000", // LIQ_THIN (medium, +18) + FREEZE_AUTH (medium, +10) = 28 MEDIUM
              volume_usd: { h24: "85000" },
              transactions: { h24: { buys: 120, sells: 110, buyers: 80, sellers: 75 } },
              price_change_percentage: { h1: "1.2", h24: "6.5" },
              pool_created_at: "2025-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${medMint}` } } },
          }],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const medSentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: medFetch, dexFallback: false }),
      rpc: new SolanaRpc(undefined, medFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [medMint]: { priceUsd: 1.0, liquidityUsd: 1_000_000 } }) }),
    });
    const warnMed = await medSentinel.checkSwapPrice(medMint, 500);
    expect(warnMed.gapBps!).toBeLessThanOrEqual(150);
    expect(warnMed.level).toBe("MEDIUM");
    expect(warnMed.verdict).toBe("WARN");

    // 3. BLOCK: WASHY at $2,500 -> paper liquidity trap (> 500 bps gap + CRITICAL wash flags)
    const blockWash = await s.checkSwapPrice(FIXTURE_MINTS.wash, 2_500);
    expect(blockWash.verdict).toBe("BLOCK");
    expect(blockWash.gapBps!).toBeGreaterThan(500);

    // 4. BLOCK: RUGGY even when clamped to minimum $50 -> honeypot + CRITICAL
    const blockRug = await s.checkSwapPrice(FIXTURE_MINTS.rug, 5); // clamps 5 -> 50
    expect(blockRug.amountUsd).toBe(50);
    expect(blockRug.isHoneypot).toBe("yes");
    expect(blockRug.verdict).toBe("BLOCK");
    expect(blockRug.reasons.some((r) => r.includes("honeypot"))).toBe(true);

    // 5. Clamping upper bound (> 100,000 -> 100,000) -> SOLID at $100K is ~769 bps -> BLOCK
    const clampedHigh = await s.checkSwapPrice(FIXTURE_MINTS.solid, 500_000);
    expect(clampedHigh.amountUsd).toBe(100_000);
    expect(clampedHigh.gapBps!).toBeGreaterThan(500);
    expect(clampedHigh.verdict).toBe("BLOCK");

    // 6. BLOCK on no Jupiter route
    const noRouteSentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: fixtureFetch, defaultDataSource: "offline-fixture", dexFallback: false }),
      rpc: new SolanaRpc(undefined, fixtureFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({}) }),
    });
    const noRoute = await noRouteSentinel.checkSwapPrice(FIXTURE_MINTS.solid, 500);
    expect(noRoute.verdict).toBe("BLOCK");
    expect(noRoute.jupiterExecUsd).toBeNull();
    expect(noRoute.gapBps).toBeNull();

    // 7. HTTP GET /price-check & MCP check_swap_quote parity
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const httpRes = await handleWeb(new Request(`https://w.test/price-check?q=${FIXTURE_MINTS.solid}&amountUsd=2500&demo=1`), opts);
    expect(httpRes.status).toBe(200);
    const httpBody: any = await httpRes.json();
    expect(httpBody.verdict).toBe("SAFE");
    expect(httpBody.amountUsd).toBe(2500);
    expect(httpBody.attribution).toBe(ATTRIBUTION);

    expect((await handleWeb(new Request("https://w.test/price-check"), opts)).status).toBe(400);
    expect((await handleWeb(new Request(`https://w.test/price-check?q=${FIXTURE_MINTS.solid}&amountUsd=nan`), opts)).status).toBe(400);
    expect((await handleWeb(new Request(`https://w.test/price-check?q=${FIXTURE_MINTS.solid}`, { method: "POST" }), opts)).status).toBe(405);

    const mcpQuote = await handleWeb(
      new Request("https://w.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 503,
          method: "tools/call",
          params: { name: "check_swap_quote", arguments: { target: FIXTURE_MINTS.wash, amountUsd: 2500 } },
        }),
      }),
      opts,
    );
    const mcpQuoteJson: any = await mcpQuote.json();
    const quoteOut = JSON.parse(mcpQuoteJson.result.content[0].text);
    expect(quoteOut.verdict).toBe("BLOCK");
    expect(quoteOut.gapBps).toBeGreaterThan(500);
  });

  it("serializes & byte-decodes unsigned Solana Legacy Memo v2 transactions (compact-u16, Base58 32-byte keys, [1,0,1] header)", () => {
    // Base58 & 32-byte pubkey checks
    const sysProg = "11111111111111111111111111111111";
    expect(decodeSolanaPubkey(sysProg)).toEqual(new Uint8Array(32));
    expect(encodeBase58(new Uint8Array(32))).toBe(sysProg);
    expect(encodeBase58(decodeSolanaPubkey(MEMO_PROGRAM_ID))).toBe(MEMO_PROGRAM_ID);
    expect(encodeBase58(decodeSolanaPubkey(SOLANA_USDC_MINT))).toBe(SOLANA_USDC_MINT);
    expect(encodeBase58(decodeSolanaPubkey(FIXTURE_BLOCKHASH))).toBe(FIXTURE_BLOCKHASH);
    expect(isValidSolanaPubkey("BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3")).toBe(true);
    expect(isValidSolanaPubkey("0OIlInvalidBase58111111111111111111111111")).toBe(false);
    // 40-char synthetic fixture mints are ~29 bytes when Base58-decoded, NOT 32-byte wallet pubkeys
    expect(isValidSolanaPubkey(FIXTURE_MINTS.rug)).toBe(false);

    // compact-u16 boundary checks (1-byte, 2-byte >=128, 3-byte >=16384)
    for (const v of [0, 1, 2, 127, 128, 139, 300, 16383, 16384, 65535]) {
      const enc = encodeCompactU16(v);
      const dec = decodeCompactU16(enc, 0);
      expect(dec.value).toBe(v);
      expect(dec.bytesRead).toBe(enc.length);
    }
    expect(encodeCompactU16(139)).toEqual(Uint8Array.from([0x8b, 0x01]));
    expect(() => decodeCompactU16(Uint8Array.from([0x80, 0x00]))).toThrow(/overlong/i);

    // Exact raw wire byte layout verification
    const feePayer = "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3";
    const memoPayload = `cg-longtail-agent:v1:${FIXTURE_MINTS.wash}:CRITICAL:${"a".repeat(64)}`; // 135 bytes (>= 128 -> 2-byte compact-u16!)
    expect(new TextEncoder().encode(memoPayload).length).toBe(135);

    const b64 = buildUnsignedMemoTransaction({
      feePayer,
      recentBlockhash: FIXTURE_BLOCKHASH,
      memoUtf8: memoPayload,
    });
    const raw = base64ToUint8(b64);

    // Byte-by-byte raw offset proof:
    expect(raw[0]).toBe(1); // 1 signature slot
    expect(raw.slice(1, 65)).toEqual(new Uint8Array(64)); // 64 zero bytes (unsigned)
    expect(Array.from(raw.slice(65, 68))).toEqual([1, 0, 1]); // header: [1, 0, 1]
    expect(raw[68]).toBe(2); // 2 account keys
    expect(raw.slice(69, 101)).toEqual(decodeSolanaPubkey(feePayer)); // 32B feePayer
    expect(raw.slice(101, 133)).toEqual(decodeSolanaPubkey(MEMO_PROGRAM_ID)); // 32B Memo v2 program
    expect(raw.slice(133, 165)).toEqual(decodeSolanaPubkey(FIXTURE_BLOCKHASH)); // 32B recentBlockhash
    expect(raw[165]).toBe(1); // 1 compiled instruction
    expect(raw[166]).toBe(1); // programIdIndex = 1 (Memo v2)
    expect(raw[167]).toBe(0); // 0 instruction account indices
    expect(Array.from(raw.slice(168, 170))).toEqual([135 & 0x7f | 0x80, 135 >> 7]); // 2-byte compact-u16 for 135B memo
    expect(new TextDecoder().decode(raw.slice(170))).toBe(memoPayload);
    expect(raw.length).toBe(170 + 135);

    // Full structural decoder round-trip
    const decoded = deserializeSolanaLegacyTx(b64);
    expect(decoded.isUnsigned).toBe(true);
    expect(decoded.signatures).toHaveLength(1);
    expect(decoded.header).toEqual({
      numRequiredSignatures: 1,
      numReadonlySignedAccounts: 0,
      numReadonlyUnsignedAccounts: 1,
    });
    expect(decoded.accountKeys).toEqual([feePayer, MEMO_PROGRAM_ID]);
    expect(decoded.recentBlockhash).toBe(FIXTURE_BLOCKHASH);
    expect(decoded.instructions).toHaveLength(1);
    expect(decoded.instructions[0].programIdIndex).toBe(1);
    expect(decoded.instructions[0].programId).toBe(MEMO_PROGRAM_ID);
    expect(decoded.instructions[0].accountKeyIndexes).toEqual([]);
    expect(decoded.instructions[0].dataUtf8).toBe(memoPayload);
  });

  it("serves spec-compliant Solana Actions / Blinks v2 (GET /actions.json, GET/POST/OPTIONS /api/actions/attest, /icon.svg)", async () => {
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const assertActionsHeaders = (res: Response) => {
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(res.headers.get("Access-Control-Allow-Methods")).toContain("GET,POST,PUT,OPTIONS");
      expect(res.headers.get("Access-Control-Allow-Headers")).toContain("X-Action-Version");
      expect(res.headers.get("Access-Control-Allow-Headers")).toContain("X-Blockchain-Ids");
      expect(res.headers.get("X-Action-Version")).toBe("2.1.3");
      expect(res.headers.get("X-Blockchain-Ids")).toBe("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
    };

    // 1. OPTIONS preflight on /actions.json and /api/actions/attest
    const optManifest = await handleWeb(new Request("https://w.test/actions.json", { method: "OPTIONS" }), opts);
    expect(optManifest.status).toBe(204);
    assertActionsHeaders(optManifest);

    const optAttest = await handleWeb(new Request("https://w.test/api/actions/attest", { method: "OPTIONS" }), opts);
    expect(optAttest.status).toBe(204);
    assertActionsHeaders(optAttest);

    // 2. GET /actions.json
    const manifestRes = await handleWeb(new Request("https://w.test/actions.json"), opts);
    expect(manifestRes.status).toBe(200);
    assertActionsHeaders(manifestRes);
    const manifest = await manifestRes.json();
    expect(manifest).toEqual({
      rules: [
        { pathPattern: "/api/actions/**", apiPath: "/api/actions/**" },
        { pathPattern: "/attest/**", apiPath: "/api/actions/attest/**" },
      ],
    });

    // 3. GET /icon.svg
    const iconRes = await handleWeb(new Request("https://w.test/icon.svg"), opts);
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get("content-type")).toContain("image/svg+xml");
    assertActionsHeaders(iconRes);
    expect(await iconRes.text()).toContain("Data by CoinGecko API");

    // 4. GET /api/actions/attest?q=<mint>&demo=1
    const getAct = await handleWeb(new Request(`https://w.test/api/actions/attest?q=${FIXTURE_MINTS.wash}&demo=1`), opts);
    expect(getAct.status).toBe(200);
    assertActionsHeaders(getAct);
    const actBody: any = await getAct.json();
    expect(actBody.type).toBe("action");
    expect(actBody.icon).toBe("https://w.test/icon.svg");
    expect(actBody.label).toBe("Anchor Memo v2 Proof");
    expect(actBody.title).toContain("WASHY / SOL");
    expect(actBody.description).toContain("citations");
    expect(actBody.description).toContain("Data by CoinGecko API");
    expect(actBody.links.actions.length).toBeGreaterThanOrEqual(2);
    expect(actBody.links.actions[1].parameters[0].name).toBe("target");

    // 5. POST /api/actions/attest?q=<mint>&demo=1 -> decodes back to exact Memo v2 SHA-256 digest!
    const feePayer = "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3";
    const expectedDossier = await mkJ().analyze(FIXTURE_MINTS.wash, "free");
    const postAct = await handleWeb(
      new Request(`https://w.test/api/actions/attest?q=${FIXTURE_MINTS.wash}&demo=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: feePayer }),
      }),
      opts,
    );
    expect(postAct.status).toBe(200);
    assertActionsHeaders(postAct);
    const postBody: any = await postAct.json();
    expect(postBody.type).toBe("transaction");
    expect(typeof postBody.transaction).toBe("string");
    expect(postBody.message).toContain("Data by CoinGecko API");

    const decodedTx = deserializeSolanaLegacyTx(postBody.transaction);
    expect(decodedTx.isUnsigned).toBe(true);
    expect(decodedTx.signatures).toHaveLength(1);
    expect(decodedTx.header).toEqual({
      numRequiredSignatures: 1,
      numReadonlySignedAccounts: 0,
      numReadonlyUnsignedAccounts: 1,
    });
    expect(decodedTx.accountKeys).toEqual([feePayer, MEMO_PROGRAM_ID]);
    expect(decodedTx.recentBlockhash).toBe(FIXTURE_BLOCKHASH);
    expect(decodedTx.instructions).toHaveLength(1);
    expect(decodedTx.instructions[0].dataUtf8).toBe(expectedDossier.attestation!.instruction.dataUtf8);

    // 6. Rejects invalid Base58 / non-32-byte account or Memo program account with 400 + Actions CORS headers
    const badAcct = await handleWeb(
      new Request(`https://w.test/api/actions/attest?q=${FIXTURE_MINTS.wash}&demo=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: "not-a-valid-solana-pubkey" }),
      }),
      opts,
    );
    expect(badAcct.status).toBe(400);
    assertActionsHeaders(badAcct);

    const memoAsPayer = await handleWeb(
      new Request(`https://w.test/api/actions/attest?q=${FIXTURE_MINTS.wash}&demo=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: MEMO_PROGRAM_ID }),
      }),
      opts,
    );
    expect(memoAsPayer.status).toBe(400);
    assertActionsHeaders(memoAsPayer);

    // 7. Deep-link path mapping (/attest/<mint> & /api/actions/attest/<mint>) matching /actions.json rules
    const deepGet = await handleWeb(new Request(`https://w.test/attest/${FIXTURE_MINTS.solid}?demo=1`), opts);
    expect(deepGet.status).toBe(200);
    assertActionsHeaders(deepGet);
    const deepGetBody: any = await deepGet.json();
    expect(deepGetBody.title).toContain("SOLID / SOL");

    const deepPost = await handleWeb(
      new Request(`https://w.test/api/actions/attest/${FIXTURE_MINTS.solid}?demo=1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: feePayer }),
      }),
      opts,
    );
    expect(deepPost.status).toBe(200);
    assertActionsHeaders(deepPost);
    const deepDecoded = deserializeSolanaLegacyTx(((await deepPost.json()) as any).transaction);
    expect(deepDecoded.instructions[0].dataUtf8).toContain(`:${FIXTURE_MINTS.solid}:LOW:`);
  });

  it("renders v0.5.0 Judge 3-Min Showcase strip with Megafilter, Price Check, Blink Inspector, and 5-Tool MCP in GET /", async () => {
    const html = await (
      await handleWeb(new Request("https://w.test/"), { sentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } })
    ).text();
    expect(html).toContain("v0.5.1");
    expect(html).toContain("JUDGE 3-MIN SHOWCASE");
    expect(html).toContain("1. Megafilter Live Scan");
    expect(html).toContain("2. Why-It-Moved + Wash Forensics");
    expect(html).toContain("3. Pre-Trade Price Check ($2,500)");
    expect(html).toContain("4. Solana Action / Blink Memo v2");
    expect(html).toContain("5-Tool MCP");
    expect(html).toContain("dial.to");
    expect(html).toContain("Unregistered dev domain may show Dialect notice; use the 1-Click Unsigned Tx Builder below.");
    expect(html).toContain("Pro /onchain/pools/megafilter");
    expect(html).toContain("renderCitationsCard(j.citations)");
    expect(html).toContain("/actions.json");
    expect(html).toContain("Data by CoinGecko API");
  });

  it("enforces blind-review hardenings: X-Accept-* Blink CORS, {target} POST body fallback, %ZZ URIError 400, megafilter sort validation, 405 Allow, and tx header invariants", async () => {
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const feePayer = "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3";

    // 1. P0: X-Accept-Action-Version & X-Accept-Blockchain-Ids allowed on OPTIONS preflight
    const opt = await handleWeb(new Request("https://w.test/api/actions/attest", { method: "OPTIONS" }), opts);
    expect(opt.status).toBe(204);
    const allowHdrs = opt.headers.get("Access-Control-Allow-Headers") ?? "";
    expect(allowHdrs).toContain("X-Accept-Action-Version");
    expect(allowHdrs).toContain("X-Accept-Blockchain-Ids");

    // 2. P1: POST /api/actions/attest?q={target} and ?q= fall through to body.data.target
    for (const qs of ["?q=%7Btarget%7D&demo=1", "?q={target}&demo=1", "?q=&demo=1"]) {
      const paramPost = await handleWeb(
        new Request(`https://w.test/api/actions/attest${qs}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ account: feePayer, data: { target: FIXTURE_MINTS.solid } }),
        }),
        opts,
      );
      expect(paramPost.status).toBe(200);
      const paramBody: any = await paramPost.json();
      const dec = deserializeSolanaLegacyTx(paramBody.transaction);
      expect(dec.instructions[0].dataUtf8).toContain(`:${FIXTURE_MINTS.solid}:LOW:`);
    }

    // 3. P1: Malformed URL percent-encoding in /api/actions/attest/* and /attest/* returns 400 + Actions CORS (not 500)
    for (const badPath of ["/api/actions/attest/%ZZ", "/attest/%E0%A4%A"]) {
      const badUri = await handleWeb(new Request(`https://w.test${badPath}`), opts);
      expect(badUri.status).toBe(400);
      expect(badUri.headers.get("X-Action-Version")).toBe("2.1.3");
      const errBody: any = await badUri.json();
      expect(errBody.message).toContain("Invalid URL encoding");
    }

    // 4. P1: Megafilter sort validation on GET /scan, MCP scan_longtail, and CoinGeckoClient
    for (const goodSort of [
      "h24_volume_usd_desc",
      "h24_tx_count_desc",
      "pool_created_at_desc",
      "reserve_in_usd_desc",
      "h24_price_change_percentage_desc",
      "h24_price_change_percentage_asc",
    ]) {
      const okSort = await handleWeb(
        new Request(`https://w.test/scan?mode=megafilter&sort=${goodSort}&demo=1`),
        opts,
      );
      expect(okSort.status).toBe(200);
    }
    const badHttpSort = await handleWeb(
      new Request("https://w.test/scan?mode=megafilter&sort=invalid_sort&demo=1"),
      opts,
    );
    expect(badHttpSort.status).toBe(400);

    const badMcpSort: any = await (
      await handleWeb(
        new Request("https://w.test/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 601,
            method: "tools/call",
            params: { name: "scan_longtail", arguments: { mode: "megafilter", sort: "invalid_sort" } },
          }),
        }),
        opts,
      )
    ).json();
    expect(badMcpSort.error.code).toBe(-32602);

    let upstreamHit = false;
    const cgGuard = new CoinGeckoClient({
      plan: "pro",
      apiKey: "PRO_K",
      fetchFn: (async () => {
        upstreamHit = true;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
    await expect(cgGuard.megafilterSolanaPools({ sort: "not_a_valid_sort" })).rejects.toThrow(/Invalid megafilter sort/);
    expect(upstreamHit).toBe(false);

    // 5. P2 + DeepSeek wire hardening: 405 Allow excludes PUT; deserializeSolanaLegacyTx enforces header counts; bytesEqual works
    const putAct = await handleWeb(new Request("https://w.test/api/actions/attest", { method: "PUT" }), opts);
    expect(putAct.status).toBe(405);
    expect(putAct.headers.get("allow")).toBe("GET, POST, OPTIONS");

    expect(bytesEqual(decodeSolanaPubkey(MEMO_PROGRAM_ID), decodeSolanaPubkey(MEMO_PROGRAM_ID))).toBe(true);
    expect(bytesEqual(decodeSolanaPubkey(feePayer), decodeSolanaPubkey(MEMO_PROGRAM_ID))).toBe(false);

    const validB64 = buildUnsignedMemoTransaction({
      feePayer,
      recentBlockhash: FIXTURE_BLOCKHASH,
      memoUtf8: "cg-longtail-agent:v1:test",
    });
    const mutatedSigHeader = base64ToUint8(validB64);
    mutatedSigHeader[65] = 2; // header.numRequiredSignatures = 2 while sigCount = 1
    expect(() => deserializeSolanaLegacyTx(uint8ToBase64(mutatedSigHeader))).toThrow(/Signature count/);

    const mutatedReadonlyCount = base64ToUint8(validB64);
    mutatedReadonlyCount[67] = 5; // numRequiredSignatures(1) + numReadonlyUnsignedAccounts(5) = 6 > accountKeys(2)
    expect(() => deserializeSolanaLegacyTx(uint8ToBase64(mutatedReadonlyCount))).toThrow(/Account key count/);
  });

  it("resolves canonical tickers (JUP, SOL, ZEC) in 1 hop instead of prefix/LP collisions (JupUSD, SOL-USDC) and prioritizes exact base-symbol matches", async () => {
    const JUP_CANON = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
    const KMNO_MINT = "KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS";
    const KMNO_LP_MINT = "KMNOLpWrapper111111111111111111111111111111";

    const seenUrls: string[] = [];
    const mockCgPro = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      seenUrls.push(u);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000000000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        // Simulate public RPC 403 on getTokenLargestAccounts
        if (body.method === "getTokenLargestAccounts") {
          return new Response("Forbidden", { status: 403 });
        }
      }
      if (u.includes(`/tokens/${JUP_CANON}/pools`)) {
        return new Response(JSON.stringify({
          data: [
            {
              attributes: {
                address: "JupRealPool1",
                name: "JUP / USDC",
                base_token_price_usd: "0.84",
                fdv_usd: "840000000",
                reserve_in_usd: "4200000",
                volume_usd: { h24: "18000000" },
                transactions: { h24: { buys: 4200, sells: 4100, buyers: 1800, sellers: 1750 } },
                price_change_percentage: { h1: "0.4", h24: "2.8" },
                pool_created_at: "2024-02-01T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${JUP_CANON}` } } },
            },
            {
              attributes: {
                address: "JupRealPool2",
                name: "JUP / SOL",
                base_token_price_usd: "0.84",
                fdv_usd: "840000000",
                reserve_in_usd: "14500000",
                volume_usd: { h24: "24000000" },
                transactions: { h24: { buys: 5100, sells: 4900, buyers: 2100, sellers: 2050 } },
                price_change_percentage: { h1: "0.4", h24: "2.8" },
                pool_created_at: "2024-02-01T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${JUP_CANON}` } } },
            },
          ],
        }), { status: 200 });
      }
      if (u.includes(`/tokens/${JUP_CANON}/info`)) {
        return new Response(JSON.stringify({
          data: {
            attributes: {
              address: JUP_CANON,
              name: "Jupiter",
              symbol: "JUP",
              gt_score: 91.2,
              gt_verified: true,
              is_honeypot: "no",
              developer_holding_percentage: "0",
              holders: { count: 850000, distribution_percentage: { top_10: "44.2", rest: "55.8" } },
              websites: ["https://jup.ag"],
              twitter_handle: "JupiterExchange",
            },
          },
        }), { status: 200 });
      }
      if (u.includes("search/pools?query=JUP")) {
        // Trap: CoinGecko search puts JupUSD first! Canonical 1-hop resolution must bypass this trap completely.
        return new Response(JSON.stringify({
          data: [{
            attributes: { address: "JupUsdTrap", name: "JupUSD / USDC", base_token_price_usd: "1.00", reserve_in_usd: "7000000", volume_usd: { h24: "50000000" } },
            relationships: { base_token: { data: { id: `solana_${JUPUSD_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (u.includes("search/pools?query=KMNO")) {
        // Non-canonical search returns KMNO-SOL LP token at index 0 and real KMNO / USDC at index 1
        return new Response(JSON.stringify({
          data: [
            {
              attributes: { address: "KmnoLpTrap", name: "KMNO-SOL / USDC", base_token_price_usd: "1.02", reserve_in_usd: "900000", volume_usd: { h24: "800000" }, transactions: { h24: { buys: 50, sells: 50, buyers: 30, sellers: 30 } }, price_change_percentage: { h1: "0", h24: "0" } },
              relationships: { base_token: { data: { id: `solana_${KMNO_LP_MINT}` } } },
            },
            {
              attributes: { address: "KmnoRealPool", name: "KMNO / USDC", base_token_price_usd: "0.145", reserve_in_usd: "2200000", volume_usd: { h24: "4500000" }, transactions: { h24: { buys: 900, sells: 850, buyers: 400, sellers: 380 } }, price_change_percentage: { h1: "1.1", h24: "5.4" } },
              relationships: { base_token: { data: { id: `solana_${KMNO_MINT}` } } },
            },
          ],
        }), { status: 200 });
      }
      if (u.includes(`/tokens/${KMNO_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: { address: "KmnoRealPool", name: "KMNO / USDC", base_token_price_usd: "0.145", reserve_in_usd: "2200000", volume_usd: { h24: "4500000" }, transactions: { h24: { buys: 900, sells: 850, buyers: 400, sellers: 380 } }, price_change_percentage: { h1: "1.1", h24: "5.4" } },
            relationships: { base_token: { data: { id: `solana_${KMNO_MINT}` } } },
          }],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const s = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: mockCgPro, dexFallback: false }),
      rpc: new SolanaRpc("https://public-rpc.test", mockCgPro),
    });

    const jupDossier = await s.analyze("JUP");
    expect(jupDossier.mint).toBe(JUP_CANON);
    expect(seenUrls.some((u) => u.includes("search/pools?query=JUP"))).toBe(false);
    // Multi-pool aggregated liquidity ($4.2M + $14.5M = $18.7M / $840M = 2.22% >= 2%) avoids false FDV_LIQ_LOW / FDV_LIQ_GAP
    expect(jupDossier.risk!.flags.map((f) => f.code)).not.toContain("FDV_LIQ_GAP");
    expect(jupDossier.risk!.flags.map((f) => f.code)).not.toContain("FDV_LIQ_LOW");
    // RPC 403 on getTokenLargestAccounts replaces null SOL-RPC-TOP10 with real CoinGecko CG-INFO-TOP10 (44.2%)
    expect(jupDossier.citations!.some((c) => c.id === "SOL-RPC-TOP10")).toBe(false);
    expect(jupDossier.citations!.find((c) => c.id === "CG-INFO-TOP10")?.value).toBe(44.2);

    const kmnoDossier = await s.analyze("KMNO");
    expect(kmnoDossier.mint).toBe(KMNO_MINT);
    expect(kmnoDossier.pool?.name).toBe("KMNO / USDC");
  });

  it("calibrates 300-swap wash-trade forensics to avoid false WASH_CHURN_SPIKE on organic directional arbitrage while catching symmetric wash churn", () => {
    // 1. Organic active pool (100 swaps, 60 wallets, 14 arb bots doing small round-trips, strong directional sell flow)
    const organicRows: unknown[] = [];
    for (let i = 0; i < 14; i++) {
      organicRows.push({ attributes: { tx_from_address: `Arb${i}`, kind: "buy", volume_in_usd: "120" } });
      organicRows.push({ attributes: { tx_from_address: `Arb${i}`, kind: "sell", volume_in_usd: "150" } });
    }
    for (let i = 0; i < 46; i++) {
      organicRows.push({ attributes: { tx_from_address: `Seller${i}`, kind: "sell", volume_in_usd: "420" } });
    }
    for (let i = 0; i < 26; i++) {
      organicRows.push({ attributes: { tx_from_address: `Buyer${i}`, kind: "buy", volume_in_usd: "180" } });
    }
    const organicTf = parseTradeForensics({ data: organicRows })!;
    expect(organicTf.sampledTrades).toBe(100);
    expect(organicTf.pingPongWallets).toBe(14);
    expect(classifyPingPongWash(organicTf)).toBeNull();

    // 2. Genuine high-volume symmetric wash churn over >40 swaps (8 bots churning 95% of volume back and forth)
    const washRows: unknown[] = [];
    for (let i = 0; i < 30; i++) {
      const bot = `WashBot${i % 8}`;
      washRows.push({ attributes: { tx_from_address: bot, kind: "buy", volume_in_usd: "2500" } });
      washRows.push({ attributes: { tx_from_address: bot, kind: "sell", volume_in_usd: "2490" } });
    }
    washRows.push({ attributes: { tx_from_address: "Retail1", kind: "buy", volume_in_usd: "150" } });
    washRows.push({ attributes: { tx_from_address: "Retail2", kind: "buy", volume_in_usd: "120" } });
    const washTf = parseTradeForensics({ data: washRows })!;
    expect(washTf.sampledTrades).toBe(62);
    expect(classifyPingPongWash(washTf)).toBe("high");

    // 3. Missing / undefined / NaN pingPongVolumeSharePct or netFlowRatio on >40 swaps never defaults to 0 to pass netRatio <= 0.25
    expect(
      classifyPingPongWash({
        ...washTf,
        sampledTrades: 62,
        uniqueWallets: 15,
        pingPongWallets: 8, // walletRatio = 0.533 (< 0.6, so requires netFlowRatio <= 0.25)
        pingPongVolumeSharePct: 70,
        netFlowRatio: undefined,
      }),
    ).toBeNull();
    expect(
      classifyPingPongWash({
        ...washTf,
        sampledTrades: 62,
        pingPongVolumeSharePct: undefined,
        netFlowRatio: 0.05,
      }),
    ).toBeNull();
  });

  it("SolanaRpc skips RPC calls on invalid mint addresses and aborts getTokenLargestAccounts when getAccountInfo fails", async () => {
    let calls = 0;
    const countingFetch = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const liveRpc = new SolanaRpc("https://rpc.test", countingFetch, 2000);
    // Syntactically invalid & non-32-byte keys make 0 network requests in live mode
    const invalid1 = await liveRpc.getMintInfo("not-base58!");
    expect(invalid1.exists).toBe(false);
    const invalid2 = await liveRpc.getMintInfo(FIXTURE_MINTS.rug); // 29-byte synthetic fixture key skipped in live timeoutMs>0 mode
    expect(invalid2.exists).toBe(false);
    expect(calls).toBe(0);
  });

  it("hardens x402 payment edge cases (normalizePriceUsdc, empty/oversized headers, unconfigured payTo guard, ambiguous settle fail-closed, timeout, and dual PAYMENT-RESPONSE headers)", async () => {
    expect(normalizePriceUsdc("")).toBe(0.02);
    expect(normalizePriceUsdc(NaN)).toBe(0.02);
    expect(normalizePriceUsdc(0)).toBe(0.02);
    expect(normalizePriceUsdc(-1)).toBe(0.02);
    expect(normalizePriceUsdc("0.05")).toBe(0.05);
    expect(paymentRequirements({ payTo: "  Addr1  ", priceUsdc: Number.NaN, resource: "/r" }).accepts[0].amount).toBe("20000");

    const baseCfg = {
      payTo: "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3",
      priceUsdc: 0.02,
      resource: "https://w.test/premium/analyze?q=" + FIXTURE_MINTS.solid,
      facilitatorUrl: "https://facilitator.test",
    };

    // Rejects blank, oversized (>16KB), control-char, or unconfigured payTo before network call
    let netCalls = 0;
    const countFetch = (async () => {
      netCalls++;
      return new Response(JSON.stringify({ isValid: true, success: true }), { status: 200 });
    }) as typeof fetch;

    expect((await verifyPaymentDetailed("   ", { ...baseCfg, fetchFn: countFetch })).ok).toBe(false);
    expect((await verifyPaymentDetailed("a".repeat(17_000), { ...baseCfg, fetchFn: countFetch })).ok).toBe(false);
    expect((await verifyPaymentDetailed("bad\x00hdr", { ...baseCfg, fetchFn: countFetch })).ok).toBe(false);
    expect((await verifyPaymentDetailed("tok", { ...baseCfg, payTo: "  ", fetchFn: countFetch })).ok).toBe(false);
    expect((await verifyPaymentDetailed("dev-paid", { ...baseCfg, payTo: "", devMode: true, fetchFn: countFetch })).ok).toBe(false);
    expect((await settlePayment("tok", { ...baseCfg, payTo: "", fetchFn: countFetch })).ok).toBe(false);
    expect((await settlePayment("dev-paid", { ...baseCfg, payTo: "", devMode: true, fetchFn: countFetch })).ok).toBe(false);
    expect(netCalls).toBe(0);

    // Ambiguous /settle payloads ({ settled: true, success: false } or { success: true, errorReason: "..." }) MUST fail closed
    const ambig1 = await settlePayment("tok", {
      ...baseCfg,
      fetchFn: (async () => new Response(JSON.stringify({ settled: true, success: false }), { status: 200 })) as typeof fetch,
    });
    expect(ambig1.ok).toBe(false);

    const ambig2 = await settlePayment("tok", {
      ...baseCfg,
      fetchFn: (async () => new Response(JSON.stringify({ success: true, errorReason: "tx_reverted" }), { status: 200 })) as typeof fetch,
    });
    expect(ambig2.ok).toBe(false);
    if (!ambig2.ok) expect(ambig2.error).toContain("tx_reverted");

    // Facilitator timeout aborts hung /verify cleanly
    const hungFetch = ((_u: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const timedOut = await verifyPaymentDetailed("tok", { ...baseCfg, timeoutMs: 25, fetchFn: hungFetch });
    expect(timedOut.ok).toBe(false);

    // Unconfigured payTo with non-dev payment header returns 503 BEFORE calling facilitator
    const uncfgRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.solid}`, { headers: { "x-payment": "signed" } }),
      { sentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02, facilitatorUrl: "https://facilitator.test", fetchFn: countFetch } },
    );
    expect(uncfgRes.status).toBe(503);
    expect(netCalls).toBe(0);

    // Empty PAYMENT-SIGNATURE falls back to non-empty X-PAYMENT; dev-paid emits PAYMENT-RESPONSE + X-PAYMENT-RESPONSE
    const fallbackHdrRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.solid}`, {
        headers: { "PAYMENT-SIGNATURE": "   ", "X-PAYMENT": "dev-paid" },
      }),
      { sentinel: mkJ(), x402: { payTo: baseCfg.payTo, priceUsdc: 0.02, devMode: true } },
    );
    expect(fallbackHdrRes.status).toBe(200);
    expect(fallbackHdrRes.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    expect(fallbackHdrRes.headers.get("X-PAYMENT-RESPONSE")).toBe(fallbackHdrRes.headers.get("PAYMENT-RESPONSE"));

    // Failed verification surfaces verificationError in 402 body while keeping PAYMENT-REQUIRED header pure
    const rejRes = await handleWeb(
      new Request(`https://w.test/premium/analyze?q=${FIXTURE_MINTS.solid}`, { headers: { "X-PAYMENT": "expired-sig" } }),
      {
        sentinel: mkJ(),
        x402: {
          payTo: baseCfg.payTo,
          priceUsdc: 0.02,
          facilitatorUrl: "https://facilitator.test",
          fetchFn: (async () => new Response(JSON.stringify({ invalidReason: "payment_expired" }), { status: 400 })) as typeof fetch,
        },
      },
    );
    expect(rejRes.status).toBe(402);
    const rejBody: any = await rejRes.json();
    expect(rejBody.verificationError).toContain("payment_expired");
    const pureReq = JSON.parse(atob(rejRes.headers.get("PAYMENT-REQUIRED")!));
    expect(pureReq.verificationError).toBeUndefined();
  });

  it("cascades keyed CoinGecko Pro 429 and wrong-plan 400 through GeckoTerminal v2 before DexScreener, guards Jupiter SPL u64::MAX, and filters NaN RPC holder amounts", async () => {
    const seen: string[] = [];
    const keyedFallbackFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      seen.push(url);
      if (url.includes("pro-api.coingecko.com")) {
        return new Response(JSON.stringify({ status: { error_code: 10011, error_message: "Demo API key cannot use pro-api" } }), { status: 400 });
      }
      if (url.includes("api.geckoterminal.com/api/v2")) {
        return fixtureFetch(u, init);
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const cg = new CoinGeckoClient({ plan: "pro", apiKey: "WRONG_PLAN_KEY", fetchFn: keyedFallbackFetch, dexFallback: false });
    const res = await cg.trendingPoolsMeta();
    expect(res.dataSource).toBe("geckoterminal-v2");
    expect(res.fallbackNotice).toContain("CoinGecko HTTP 400");
    expect(res.pools.length).toBe(3);
    expect(seen.some((u) => u.includes("api.geckoterminal.com/api/v2/networks/solana/trending_pools"))).toBe(true);

    // Jupiter SPL u64::MAX guard: 9-decimal sub-micro-cent token ($1e-8) at $10,000 => 1e21 > u64::MAX => 0 network calls
    let jupNetCalls = 0;
    const jup = new JupiterClient({
      fetchFn: (async () => {
        jupNetCalls++;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
    const u64Overflow = await jup.quoteSwapToUsdc(FIXTURE_MINTS.solid, 9, 1e-8, 10_000);
    expect(u64Overflow.route).toBe(false);
    expect(u64Overflow.error).toBe("invalid swap amount");
    expect(jupNetCalls).toBe(0);

    // SolanaRpc NaN holder amounts never poison top1Pct / top10Pct with NaN
    const nanHolderRpc = new SolanaRpc(
      "https://rpc.test",
      (async (_u, init) => {
        const req = JSON.parse(String(init?.body ?? "{}"));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: [{ amount: "not_a_number" }, { amount: null }] },
        }), { status: 200 });
      }) as typeof fetch,
    );
    const mintInfo = await nanHolderRpc.getMintInfo("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(mintInfo.exists).toBe(true);
    expect(mintInfo.top1Pct).toBeNull();
    expect(mintInfo.top10Pct).toBeNull();
  });

  it("serves Solana Actions /api/actions/price-check (GET + POST unsigned swap-gate Memo v2 tx) and enforces 64KB POST body limit (413)", async () => {
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const feePayer = "BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3";

    const getCard = await handleWeb(
      new Request(`https://w.test/api/actions/price-check?q=${FIXTURE_MINTS.wash}&amountUsd=2500&demo=1`),
      opts,
    );
    expect(getCard.status).toBe(200);
    expect(getCard.headers.get("X-Action-Version")).toBe("2.1.3");
    const cardBody: any = await getCard.json();
    expect(cardBody.type).toBe("action");
    expect(cardBody.title).toContain("[BLOCK]");
    expect(cardBody.description).toContain("Data by CoinGecko API");

    // Parameterized POST with {target} & {amountUsd} resolved from body.data
    const expectedGate = await mkJ().checkSwapPrice(FIXTURE_MINTS.wash, 2500);
    const postGate = await handleWeb(
      new Request("https://w.test/api/actions/price-check?q={target}&amountUsd={amountUsd}&demo=1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: feePayer, data: { target: FIXTURE_MINTS.wash, amountUsd: 2500 } }),
      }),
      opts,
    );
    expect(postGate.status).toBe(200);
    expect(postGate.headers.get("X-Action-Version")).toBe("2.1.3");
    const postBody: any = await postGate.json();
    expect(postBody.type).toBe("transaction");
    expect(postBody.priceCheck.verdict).toBe("BLOCK");
    const decoded = deserializeSolanaLegacyTx(postBody.transaction);
    expect(decoded.isUnsigned).toBe(true);
    expect(decoded.accountKeys).toEqual([feePayer, MEMO_PROGRAM_ID]);
    expect(decoded.instructions[0].dataUtf8).toBe(expectedGate.attestation.instruction.dataUtf8);

    // 64KB POST body limit returns 413 on both /mcp and /api/actions/*
    const huge = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(70_000) });
    const mcp413 = await handleWeb(new Request("https://w.test/mcp", { method: "POST", body: huge }), opts);
    expect(mcp413.status).toBe(413);

    const act413 = await handleWeb(
      new Request("https://w.test/api/actions/attest?q=BONK", { method: "POST", body: huge }),
      opts,
    );
    expect(act413.status).toBe(413);
    expect(act413.headers.get("X-Action-Version")).toBe("2.1.3");
  });

  it("calibrates blue-chip price-check to SAFE (BONK/JUP/SOL profiles) while preserving WARN/BLOCK on authority, honeypot, and illiquid microcaps", async () => {
    const BONK_MINT = CANONICAL_SOLANA_MINTS.bonk;
    const JUP_MINT = CANONICAL_SOLANA_MINTS.jup;
    const SOL_MINT = CANONICAL_SOLANA_MINTS.sol;
    const FREEZE_MINT = "FreezeLowRiskMint11111111111111111111111111";
    const MICRO_DOM_MINT = "MicroDomRiskMint111111111111111111111111111";

    const mockFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        const mint = req.params?.[0];
        if (req.method === "getAccountInfo") {
          const freeze = mint === FREEZE_MINT ? "FreezeAuth11111111111111111111111111111111" : null;
          return new Response(JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000000000", mintAuthority: null, freezeAuthority: freeze } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${BONK_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [
            {
              attributes: {
                address: "BonkPool1", name: "Bonk / SOL", base_token_price_usd: "0.00001", fdv_usd: "167000000",
                reserve_in_usd: "187500", volume_usd: { h24: "176000" },
                transactions: { h24: { buys: 400, sells: 380, buyers: 160, sellers: 150 } },
                price_change_percentage: { h1: "0.2", h24: "2.1" }, pool_created_at: "2023-01-01T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${BONK_MINT}` } } },
            },
            {
              attributes: {
                address: "BonkPool2", name: "Bonk / USDC", base_token_price_usd: "0.00001", fdv_usd: "167000000",
                reserve_in_usd: "380000", volume_usd: { h24: "420000" },
                transactions: { h24: { buys: 500, sells: 490, buyers: 220, sellers: 210 } },
                price_change_percentage: { h1: "0.2", h24: "2.1" }, pool_created_at: "2023-01-01T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${BONK_MINT}` } } },
            },
          ],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${BONK_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 58.9, gt_verified: true, is_honeypot: "unknown", holders: { distribution_percentage: { top_10: "40.9" } } } },
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [
            {
              attributes: {
                address: "JupPool1", name: "JUP / SOL", base_token_price_usd: "1.00", fdv_usd: "1400000000",
                reserve_in_usd: "1420000", volume_usd: { h24: "708000" },
                transactions: { h24: { buys: 800, sells: 750, buyers: 300, sellers: 290 } },
                price_change_percentage: { h1: "0.1", h24: "-1.2" }, pool_created_at: "2024-01-31T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
            },
            {
              attributes: {
                address: "JupPool2", name: "JUP / USDC", base_token_price_usd: "1.00", fdv_usd: "1400000000",
                reserve_in_usd: "1650000", volume_usd: { h24: "2100000" },
                transactions: { h24: { buys: 1400, sells: 1350, buyers: 600, sellers: 580 } },
                price_change_percentage: { h1: "0.1", h24: "-1.2" }, pool_created_at: "2024-01-31T00:00:00Z",
              },
              relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
            },
          ],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 89.6, gt_verified: true, is_honeypot: "unknown", holders: { distribution_percentage: { top_10: "64.7" } } } },
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${SOL_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "SolPool1", name: "SOL / USDC", base_token_price_usd: "180.0", fdv_usd: "863000000",
              reserve_in_usd: "14873192", volume_usd: { h24: "83122138" },
              transactions: { h24: { buys: 4250, sells: 4250, buyers: 500, sellers: 500 } },
              price_change_percentage: { h1: "0.3", h24: "1.5" }, pool_created_at: "2022-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${SOL_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${SOL_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 89.6, gt_verified: true, is_honeypot: "unknown", holders: { distribution_percentage: { top_10: "59.6" } } } },
        }), { status: 200 });
      }
      if (url.includes("SolPool1/trades")) {
        const rows: unknown[] = [
          { attributes: { tx_from_address: "ArbMM1", kind: "buy", volume_in_usd: "57800" } },
          { attributes: { tx_from_address: "ArbMM1", kind: "sell", volume_in_usd: "57800" } },
        ];
        for (let i = 0; i < 42; i++) {
          rows.push({ attributes: { tx_from_address: `Organic${i}`, kind: i % 2 === 0 ? "buy" : "sell", volume_in_usd: "2000" } });
        }
        return new Response(JSON.stringify({ data: rows }), { status: 200 });
      }
      if (url.includes(`/tokens/${FREEZE_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "FreezePool1", name: "FRZ / USDC", base_token_price_usd: "1.00", fdv_usd: "2000000",
              reserve_in_usd: "500000", volume_usd: { h24: "150000" },
              transactions: { h24: { buys: 200, sells: 180, buyers: 120, sellers: 110 } },
              price_change_percentage: { h1: "0.1", h24: "1.0" }, pool_created_at: "2024-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${FREEZE_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${MICRO_DOM_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "MicroDomPool1", name: "DOM / SOL", base_token_price_usd: "0.10", fdv_usd: "25000000",
              reserve_in_usd: "80000", volume_usd: { h24: "300000" },
              transactions: { h24: { buys: 500, sells: 500, buyers: 50, sellers: 50 } },
              price_change_percentage: { h1: "2.0", h24: "12.0" }, pool_created_at: "2024-06-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${MICRO_DOM_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes("MicroDomPool1/trades")) {
        return new Response(JSON.stringify({
          data: [
            { attributes: { tx_from_address: "WhaleBot1", kind: "buy", volume_in_usd: "60000" } },
            { attributes: { tx_from_address: "Retail1", kind: "buy", volume_in_usd: "10000" } },
            { attributes: { tx_from_address: "Retail2", kind: "sell", volume_in_usd: "10000" } },
            { attributes: { tx_from_address: "Retail3", kind: "buy", volume_in_usd: "8000" } },
            { attributes: { tx_from_address: "Retail4", kind: "sell", volume_in_usd: "6000" } },
            { attributes: { tx_from_address: "Retail5", kind: "buy", volume_in_usd: "6000" } },
          ],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const s = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: mockFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", mockFetch),
      jupiter: new JupiterClient({
        fetchFn: jupiterFixtureFetch({
          [BONK_MINT]: { priceUsd: 0.00001, liquidityUsd: 2_000_000 },
          [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 5_000_000 },
          [SOL_MINT]: { priceUsd: 180.0, liquidityUsd: 20_000_000 },
          [FREEZE_MINT]: { priceUsd: 1.0, liquidityUsd: 2_000_000 },
          [MICRO_DOM_MINT]: { priceUsd: 0.10, liquidityUsd: 2_000_000 },
        }),
      }),
    });

    const bonk = await s.checkSwapPrice("BONK", 2_500);
    expect(bonk.level).toBe("LOW");
    expect(bonk.verdict).toBe("SAFE");

    const jup = await s.checkSwapPrice("JUP", 2_500);
    expect(jup.level).toBe("LOW");
    expect(jup.verdict).toBe("SAFE");

    const sol = await s.checkSwapPrice("SOL", 2_500);
    expect(sol.level).toBe("LOW");
    expect(sol.verdict).toBe("SAFE");

    // Hard authority flag (FREEZE_AUTH) still triggers WARN even when score is LOW (10/100)
    const frz = await s.checkSwapPrice(FREEZE_MINT, 2_500);
    expect(frz.level).toBe("LOW");
    expect(frz.riskScore).toBe(10);
    expect(frz.verdict).toBe("WARN");
    expect(frz.reasons.some((r) => r.includes("FREEZE_AUTH"))).toBe(true);

    // Illiquid microcap (< $1M) still catches FDV_LIQ_GAP, REPEAT_TRADERS, and WALLET_VOLUME_DOMINANCE -> WARN
    const micro = await s.checkSwapPrice(MICRO_DOM_MINT, 2_500);
    expect(micro.level).toBe("MEDIUM");
    expect(micro.verdict).toBe("WARN");
    expect(micro.reasons.some((r) => r.includes("FDV_LIQ_GAP"))).toBe(true);
    expect(micro.reasons.some((r) => r.includes("WALLET_VOLUME_DOMINANCE"))).toBe(true);

    // Low-score pool with WALLET_VOLUME_DOMINANCE (12/100 LOW) still triggers WARN via HARD_WARN_FLAG_CODES
    const lowDomReport = scoreRisk(
      {
        address: "LowDomPool", name: "LOWDOM / USDC", mint: MICRO_DOM_MINT,
        priceUsd: 1, fdvUsd: 500_000, marketCapUsd: 500_000, liquidityUsd: 250_000,
        volume24hUsd: 200_000, buys24h: 100, sells24h: 100, buyers24h: 80, sellers24h: 80,
        priceChange24hPct: 2, priceChange1hPct: 0.5, createdAt: "2024-01-01T00:00:00Z",
      },
      null,
      Date.now(),
      {
        tradeForensics: {
          sampledTrades: 20, uniqueWallets: 10, buyCount: 10, sellCount: 10,
          buyVolumeUsd: 100_000, sellVolumeUsd: 100_000, netOrderFlowUsd: 0,
          pingPongWallets: 0, pingPongVolumeSharePct: 0, netFlowRatio: 0,
          topWalletAddress: "Whale1", topWalletVolumeSharePct: 55, anomalousTrades: 0, sampleTxHash: null,
        },
      },
    );
    expect(lowDomReport.level).toBe("LOW");
    expect(lowDomReport.flags.map((f) => f.code)).toContain("WALLET_VOLUME_DOMINANCE");

    // Low-GT-score or unverified $1M pool never qualifies for isInstitutionalPool relaxation
    const fakeDeepReport = scoreRisk(
      {
        address: "FakeDeepPool", name: "FAKEDEEP / USDC", mint: MICRO_DOM_MINT,
        priceUsd: 1, fdvUsd: 10_000_000, marketCapUsd: 10_000_000, liquidityUsd: 1_200_000,
        volume24hUsd: 1_500_000, buys24h: 500, sells24h: 500, buyers24h: 40, sellers24h: 40,
        priceChange24hPct: 1, priceChange1hPct: 0, createdAt: "2024-01-01T00:00:00Z",
      },
      null,
      Date.now(),
      {
        tokenIntel: {
          mint: MICRO_DOM_MINT, name: "FakeDeep", symbol: "FAKE", coingeckoCoinId: null,
          gtScore: 30, gtVerified: false, isHoneypot: "no", developerAddress: null, developerHoldingPct: null,
          holdersCount: 100, holdersTop10Pct: 40, holdersRestPct: 60, websites: [], twitterHandle: null,
          telegramHandle: null, discordUrl: null, categories: [], launchpad: null,
        },
        tradeForensics: {
          sampledTrades: 50, uniqueWallets: 20, buyCount: 25, sellCount: 25,
          buyVolumeUsd: 500_000, sellVolumeUsd: 500_000, netOrderFlowUsd: 0,
          pingPongWallets: 0, pingPongVolumeSharePct: 0, netFlowRatio: 0,
          topWalletAddress: "Whale1", topWalletVolumeSharePct: 60, anomalousTrades: 0, sampleTxHash: null,
        },
      },
    );
    expect(fakeDeepReport.flags.map((f) => f.code)).toEqual(
      expect.arrayContaining(["REPEAT_TRADERS", "WALLET_VOLUME_DOMINANCE", "LOW_GT_SCORE"]),
    );

    // Both RPC mintInfo and CoinGecko tokenIntel unavailable -> never return SAFE (WARN)
    const unverifiedFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") return new Response("rpc error", { status: 503 });
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "UnverPool1", name: "UNVER / USDC", base_token_price_usd: "1.00", fdv_usd: "500000",
              reserve_in_usd: "500000", volume_usd: { h24: "200000" },
              transactions: { h24: { buys: 200, sells: 190, buyers: 100, sellers: 95 } },
              price_change_percentage: { h1: "0.1", h24: "1.0" }, pool_created_at: "2024-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
          }],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const unverSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: unverifiedFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", unverifiedFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 2_000_000 } }) }),
    });
    const unverReport = await unverSentinel.checkSwapPrice(JUP_MINT, 2_500);
    expect(unverReport.verdict).toBe("WARN");
    expect(unverReport.reasons.some((r) => r.includes("both unavailable"))).toBe(true);

    // Critically thin pool (< $5,000 liquidity) -> BLOCK even if score < 70 and gap <= 150 bps
    const thinCritFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "CritThinPool", name: "THIN / USDC", base_token_price_usd: "1.00", fdv_usd: "50000",
              reserve_in_usd: "3500", volume_usd: { h24: "12000" },
              transactions: { h24: { buys: 40, sells: 35, buyers: 25, sellers: 20 } },
              price_change_percentage: { h1: "0.1", h24: "1.0" }, pool_created_at: "2024-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
          }],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const thinCritSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: thinCritFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", thinCritFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 2_000_000 } }) }),
    });
    const thinCritReport = await thinCritSentinel.checkSwapPrice(JUP_MINT, 2_500);
    expect(thinCritReport.verdict).toBe("BLOCK");
    expect(thinCritReport.reasons.some((r) => r.includes("critically thin"))).toBe(true);

    // Institutional pool ($2M liq, $2M vol, gtVerified=true) still catches extreme repeat-trader (>20) & dominance (>80%) -> WARN
    const instExtremeFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "InstExtPool", name: "INSTEXT / USDC", base_token_price_usd: "1.00", fdv_usd: "10000000",
              reserve_in_usd: "2000000", volume_usd: { h24: "2000000" },
              transactions: { h24: { buys: 1250, sells: 1250, buyers: 50, sellers: 50 } }, // 25 trades/trader > 20
              price_change_percentage: { h1: "0.2", h24: "2.0" }, pool_created_at: "2024-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 85, gt_verified: true, is_honeypot: "no", holders: { distribution_percentage: { top_10: "40" } } } },
        }), { status: 200 });
      }
      if (url.includes("InstExtPool/trades")) {
        return new Response(JSON.stringify({
          data: [
            { attributes: { tx_from_address: "DominantWhale", kind: "buy", volume_in_usd: "85000" } },
            { attributes: { tx_from_address: "Other1", kind: "sell", volume_in_usd: "3000" } },
            { attributes: { tx_from_address: "Other2", kind: "buy", volume_in_usd: "3000" } },
            { attributes: { tx_from_address: "Other3", kind: "sell", volume_in_usd: "3000" } },
            { attributes: { tx_from_address: "Other4", kind: "buy", volume_in_usd: "3000" } },
            { attributes: { tx_from_address: "Other5", kind: "sell", volume_in_usd: "3000" } },
          ],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const instExtSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: instExtremeFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", instExtremeFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 5_000_000 } }) }),
    });
    const instExtReport = await instExtSentinel.checkSwapPrice(JUP_MINT, 2_500);
    expect(instExtReport.level).toBe("MEDIUM");
    expect(instExtReport.verdict).toBe("WARN");
    expect(instExtReport.reasons.some((r) => r.includes("REPEAT_TRADERS") && r.includes("WALLET_VOLUME_DOMINANCE"))).toBe(true);
  });

  it("enforces v0.5.1 audit hardenings: RPC-required SAFE gate, unverified compare exit guard, OHLCV/trades sanitization, Jupiter 429 vs no_route & min-unit slippage, DexScreener path guard, per-endpoint citations, and MCP JSON-RPC 2.0", async () => {
    const BONK_MINT = CANONICAL_SOLANA_MINTS.bonk;
    const JUP_MINT = CANONICAL_SOLANA_MINTS.jup;

    // 1. checkSwapPrice NEVER returns SAFE when Solana RPC mint authority verification fails (even with gtVerified=true)
    const rpcDownFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") return new Response("rpc down", { status: 503 });
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "JupPoolRpcDown", name: "JUP / USDC", base_token_price_usd: "1.00", fdv_usd: "100000000",
              reserve_in_usd: "1500000", volume_usd: { h24: "1200000" },
              transactions: { h24: { buys: 400, sells: 380, buyers: 160, sellers: 150 } },
              price_change_percentage: { h1: "0.2", h24: "1.5" }, pool_created_at: "2023-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 90, gt_verified: true, is_honeypot: "no", holders: { distribution_percentage: { top_10: "35" } } } },
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const rpcDownSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: rpcDownFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", rpcDownFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 5_000_000 } }) }),
    });
    const rpcDownGate = await rpcDownSentinel.checkSwapPrice("JUP", 1_000);
    expect(rpcDownGate.verdict).toBe("WARN");
    expect(rpcDownGate.reasons.some((r) => r.includes("Solana RPC failed"))).toBe(true);

    // 1b. checkSwapPrice NEVER returns SAFE when CoinGecko /info tokenIntel is unavailable (even with RPC mintInfo ok)
    const infoDownFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: "1000000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "JupPoolInfoDown", name: "JUP / USDC", base_token_price_usd: "1.00", fdv_usd: "100000000",
              reserve_in_usd: "1500000", volume_usd: { h24: "1200000" },
              transactions: { h24: { buys: 400, sells: 380, buyers: 160, sellers: 150 } },
              price_change_percentage: { h1: "0.2", h24: "1.5" }, pool_created_at: "2023-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${JUP_MINT}` } } },
          }],
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const infoDownSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: infoDownFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", infoDownFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 5_000_000 } }) }),
    });
    const infoDownGate = await infoDownSentinel.checkSwapPrice("JUP", 1_000);
    expect(infoDownGate.verdict).toBe("WARN");
    expect(infoDownGate.reasons.some((r) => r.includes("/tokens/{mint}/info"))).toBe(true);

    // 1c. checkSwapPrice ALWAYS returns BLOCK when RPC reports mintInfo.exists === false (even with gtVerified=true)
    const missingMintFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: null } }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      return infoDownFetch(u, init);
    }) as typeof fetch;
    const missingMintSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: missingMintFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", missingMintFetch),
      jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch({ [JUP_MINT]: { priceUsd: 1.0, liquidityUsd: 5_000_000 } }) }),
    });
    const missingMintGate = await missingMintSentinel.checkSwapPrice("JUP", 1_000);
    expect(missingMintGate.verdict).toBe("BLOCK");
    expect(missingMintGate.reasons.some((r) => r.includes("not a valid SPL token mint"))).toBe(true);

    // 2. Sentinel.compare NEVER marks safe=true when Jupiter exit liquidity is unavailable/unverified
    const noExitSentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: fixtureFetch }),
      rpc: new SolanaRpc(undefined, fixtureFetch),
      jupiter: new JupiterClient({ fetchFn: (async () => new Response("rate limited", { status: 429 })) as typeof fetch }),
    });
    const noExitCmp = await noExitSentinel.compare([FIXTURE_MINTS.solid, FIXTURE_MINTS.wash]);
    expect(noExitCmp.matrix[0].exitStatus).toBe("unavailable");
    expect(noExitCmp.recommendedPick.safe).toBe(false);
    expect(noExitCmp.recommendedPick.summary).toContain("NO SAFE PICK");
    expect(noExitCmp.recommendedPick.summary).toContain("unverified");

    // 3. parseOhlcvCandles rejects null/empty/boolean rows; parseTradeForensics ignores unknown trade kinds
    const cleanedCandles = parseOhlcvCandles({
      data: {
        attributes: {
          ohlcv_list: [
            [1700000000, null, 1.2, 0.9, 1.1, 100],
            [1700003600, 1.0, "", 0.9, 1.1, 100],
            [1700007200, true, 1.2, 0.9, 1.1, 100],
            [1700010800, 1.0, 1.2, 0.9, 1.1, null],
            [1700014400, 1.0, 1.2, 0.9, 1.1, 500],
          ],
        },
      },
    });
    expect(cleanedCandles).toHaveLength(1);
    expect(cleanedCandles[0].timestamp).toBe(1700014400);

    const unknownKindTf = parseTradeForensics({
      data: [
        { attributes: { tx_from_address: "W1", kind: "buy", volume_in_usd: "100" } },
        { attributes: { tx_from_address: "W1", kind: "transfer", volume_in_usd: "9900" } },
      ],
    });
    expect(unknownKindTf).not.toBeNull();
    expect(unknownKindTf!.sampledTrades).toBe(1);
    expect(unknownKindTf!.topWalletVolumeSharePct).toBe(100);

    // 4. Jupiter 429/403 yields unavailable (never NO_EXIT_ROUTE), and coarse-decimal 1-unit clamp measures slippage against actual rounded input
    const jup429 = new JupiterClient({ fetchFn: (async () => new Response("rate limit", { status: 429 })) as typeof fetch });
    const exit429 = await jup429.simulateExit(BONK_MINT, 5, 0.00001);
    expect(exit429.status).toBe("unavailable");
    expect(exit429.maxSafeExitUsd).toBeNull();

    const coarseJup = new JupiterClient({
      sizesUsd: [500],
      fetchFn: (async () => new Response(JSON.stringify({ outAmount: "400000000", priceImpactPct: "0" }), { status: 200 })) as typeof fetch,
    });
    const coarseQuote = await coarseJup.quoteSwapToUsdc(BONK_MINT, 0, 400, 500);
    expect(coarseQuote.route).toBe(true);
    expect(coarseQuote.tokenAmountSold).toBe(1);
    expect(coarseQuote.slippagePct).toBe(0);
    const coarseExit = await coarseJup.simulateExit(BONK_MINT, 0, 400);
    expect(coarseExit.maxSafeExitUsd).toBe(400);

    // Coarse rounding just inside 1% ($496) and sub-cent ($499.999) preserve full precision below $500
    const coarse496 = new JupiterClient({
      sizesUsd: [500],
      fetchFn: (async () => new Response(JSON.stringify({ outAmount: "496000000", priceImpactPct: "0" }), { status: 200 })) as typeof fetch,
    });
    expect((await coarse496.simulateExit(BONK_MINT, 0, 496)).maxSafeExitUsd).toBe(496);
    const coarseSubCent = new JupiterClient({
      sizesUsd: [500],
      fetchFn: (async () => new Response(JSON.stringify({ outAmount: "499999000", priceImpactPct: "0" }), { status: 200 })) as typeof fetch,
    });
    const subCentExit = await coarseSubCent.simulateExit(BONK_MINT, 0, 499.999);
    expect(subCentExit.maxSafeExitUsd).toBe(499.999);
    expect(subCentExit.maxSafeExitUsd!).toBeLessThan(500);

    // Mixed [COULD_NOT_FIND_ANY_ROUTE + 429] and non-route HTTP 404/400(INVALID_REQUEST) remain unavailable (never NO_EXIT_ROUTE)
    const mixedFail = summarizeExit([
      { sellUsd: 500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 400 (COULD_NOT_FIND_ANY_ROUTE)" },
      { sellUsd: 2500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 429" },
    ]);
    expect(mixedFail.status).toBe("unavailable");
    expect(exitFlag(mixedFail)).toBeNull();
    const err404 = summarizeExit([
      { sellUsd: 500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 404" },
      { sellUsd: 2500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 400 (INVALID_REQUEST)" },
    ]);
    expect(err404.status).toBe("unavailable");
    const jupBadMsg = new JupiterClient({
      sizesUsd: [500],
      fetchFn: (async () => new Response(JSON.stringify({ message: "malformed param" }), { status: 400 })) as typeof fetch,
    });
    expect((await jupBadMsg.simulateExit(BONK_MINT, 5, 0.00001)).status).toBe("unavailable");
    // Unrepresentable trade size (< 1 base unit on 0-decimal $600 token for $500 request) is rejected cleanly
    const subUnitQuote = await coarseJup.quoteSwapToUsdc(BONK_MINT, 0, 600, 500);
    expect(subUnitQuote.route).toBe(false);
    expect(subUnitQuote.error).toBe("swap size below 1 base token unit");

    // compare() marks safe=false when exitStatus="ok" on a coarse token whose maxSafeExitUsd < $500
    const COARSE_MINT = "CoarseMint111111111111111111111111111111111";
    const coarseFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 0, supply: "10000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${COARSE_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "CoarsePool1", name: "COARSE / USDC", base_token_price_usd: "400", fdv_usd: "4000000",
              reserve_in_usd: "500000", volume_usd: { h24: "200000" },
              transactions: { h24: { buys: 100, sells: 90, buyers: 50, sellers: 45 } },
              price_change_percentage: { h1: "0.1", h24: "1.0" }, pool_created_at: "2024-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${COARSE_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${COARSE_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 80, gt_verified: true, is_honeypot: "no", holders: { distribution_percentage: { top_10: "30" } } } },
        }), { status: 200 });
      }
      return fixtureFetch(u, init);
    }) as typeof fetch;
    const coarseCmpSentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: coarseFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", coarseFetch),
      jupiter: coarseJup,
    });
    const coarseCmp = await coarseCmpSentinel.compare([COARSE_MINT, FIXTURE_MINTS.rug]);
    expect(coarseCmp.matrix[0].mint).toBe(COARSE_MINT);
    expect(coarseCmp.matrix[0].exitStatus).toBe("ok");
    expect(coarseCmp.matrix[0].maxSafeExitUsd).toBe(400);
    expect(coarseCmp.recommendedPick.safe).toBe(false);
    expect(coarseCmp.recommendedPick.summary).toContain("NO SAFE PICK");

    // compare() selects qualifying lower-ranked candidate instead of falsely reporting NO SAFE PICK when matrix[0] has unverified/sub-500 exit
    const QUAL_MINT = "Qua1Pick11111111111111111111111111111111111";
    const qualFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          const mint = req.params?.[0];
          const dec = mint === COARSE_MINT ? 0 : 6;
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: dec, supply: "1000000000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes(`/tokens/${QUAL_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "QualPool1", name: "QUAL / USDC", base_token_price_usd: "1.00", fdv_usd: "1000000",
              reserve_in_usd: "22000", // LIQ_THIN (+18) + YOUNG_POOL (+4) = 22 MEDIUM
              volume_usd: { h24: "40000" },
              transactions: { h24: { buys: 100, sells: 90, buyers: 50, sellers: 45 } },
              price_change_percentage: { h1: "0.2", h24: "2.0" },
              pool_created_at: new Date(Date.now() - 3 * 24 * 3_600_000).toISOString(),
            },
            relationships: { base_token: { data: { id: `solana_${QUAL_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${QUAL_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 70, gt_verified: true, is_honeypot: "no", holders: { distribution_percentage: { top_10: "35" } } } },
        }), { status: 200 });
      }
      return coarseFetch(u, init);
    }) as typeof fetch;
    const qualJupFetch = (async (u: RequestInfo | URL) => {
      const url = String(u);
      if (url.includes(`inputMint=${COARSE_MINT}`)) {
        return new Response(JSON.stringify({ outAmount: "400000000", priceImpactPct: "0" }), { status: 200 });
      }
      if (url.includes(`inputMint=${QUAL_MINT}`)) {
        const amt = Number(new URL(url).searchParams.get("amount") ?? 0);
        const out = Math.floor(amt * 0.99);
        return new Response(JSON.stringify({ outAmount: String(out), priceImpactPct: "0.01" }), { status: 200 });
      }
      return new Response("{}", { status: 400 });
    }) as typeof fetch;
    const qualCmpSentinel = new Sentinel({
      cg: new CoinGeckoClient({ fetchFn: qualFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", qualFetch),
      jupiter: new JupiterClient({ sizesUsd: [500], fetchFn: qualJupFetch }),
    });
    const qualCmp = await qualCmpSentinel.compare([COARSE_MINT, QUAL_MINT]);
    expect(qualCmp.matrix[0].mint).toBe(COARSE_MINT);
    expect(qualCmp.recommendedPick.safe).toBe(true);
    expect(qualCmp.recommendedPick.mint).toBe(QUAL_MINT);

    // 5. DexScreenerClient.discoverPools rejects malformed/path-injection tokenAddress values
    const seenDexUrls: string[] = [];
    const { DexScreenerClient } = await import("../src/dexscreener.js");
    const dex = new DexScreenerClient({
      fetchFn: (async (u: RequestInfo | URL) => {
        const s = String(u);
        seenDexUrls.push(s);
        if (s.includes("/token-boosts/")) {
          return new Response(JSON.stringify([
            { chainId: "solana", tokenAddress: "../../admin?inject=1" },
            { chainId: "solana", tokenAddress: "not-a-32byte-key" },
            { chainId: "solana", tokenAddress: BONK_MINT },
          ]), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }) as typeof fetch,
    });
    await dex.discoverPools("new");
    const batchCall = seenDexUrls.find((u) => u.includes("/tokens/v1/solana/"));
    expect(batchCall).toBe(`https://api.dexscreener.com/tokens/v1/solana/${BONK_MINT}`);

    // 6. Per-endpoint source attribution when pools come from CoinGecko Pro and aux endpoints fall back to GeckoTerminal v2
    const mixedSrcFetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (init?.method === "POST") {
        const req = JSON.parse(String(init.body));
        if (req.method === "getAccountInfo") {
          return new Response(JSON.stringify({
            jsonrpc: "2.0", id: 1,
            result: { value: { data: { parsed: { type: "mint", info: { decimals: 5, supply: "1000000000", mintAuthority: null, freezeAuthority: null } } } } },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
      }
      if (url.includes("pro-api.coingecko.com") && url.includes(`/tokens/${BONK_MINT}/pools`)) {
        return new Response(JSON.stringify({
          data: [{
            attributes: {
              address: "BonkProPool", name: "Bonk / USDC", base_token_price_usd: "0.00001", fdv_usd: "10000000",
              reserve_in_usd: "1500000", volume_usd: { h24: "1200000" },
              transactions: { h24: { buys: 400, sells: 380, buyers: 160, sellers: 150 } },
              price_change_percentage: { h1: "0.2", h24: "1.5" }, pool_created_at: "2023-01-01T00:00:00Z",
            },
            relationships: { base_token: { data: { id: `solana_${BONK_MINT}` } } },
          }],
        }), { status: 200 });
      }
      if (url.includes("pro-api.coingecko.com") && url.includes(`/tokens/${BONK_MINT}/info`)) {
        return new Response("rate limit", { status: 429 });
      }
      if (url.includes("api.geckoterminal.com/api/v2") && url.includes(`/tokens/${BONK_MINT}/info`)) {
        return new Response(JSON.stringify({
          data: { attributes: { gt_score: 75, gt_verified: true, is_honeypot: "no" } },
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const mixedSentinel = new Sentinel({
      cg: new CoinGeckoClient({ plan: "pro", apiKey: "PRO_K", fetchFn: mixedSrcFetch, dexFallback: false }),
      rpc: new SolanaRpc("https://rpc.test", mixedSrcFetch),
    });
    const mixedDossier = await mixedSentinel.analyze(BONK_MINT);
    expect(mixedDossier.citations?.find((c) => c.id === "CG-POOL-PRICE")?.source).toBe("CoinGecko Analyst Pro Onchain API");
    expect(mixedDossier.citations?.find((c) => c.id === "CG-INFO-GTSCORE")?.source).toBe("CoinGecko Onchain (GeckoTerminal v2)");
    // DexScreener fallback citations point to DexScreener /latest/dex/tokens/{mint} and pairs[*].* fields
    const dexCitations = buildCitations({
      dataSource: "dexscreener-solana-fallback",
      fetchedAt: "2026-12-11T00:00:00Z",
      mint: BONK_MINT,
      pool: mixedDossier.pool,
      mintInfo: null,
      tokenIntel: null,
      whyItMoved: null,
      tradeForensics: null,
      exitLiquidity: null,
    });
    expect(dexCitations.find((c) => c.id === "CG-POOL-PRICE")?.endpoint).toBe(`/latest/dex/tokens/${BONK_MINT}`);
    expect(dexCitations.find((c) => c.id === "CG-POOL-PRICE")?.fieldPath).toBe("pairs[*].priceUsd");

    // 7. MCP JSON-RPC 2.0 strict envelope checks & UI HTML updates compile cleanly
    const opts = { sentinel: mkJ(), demoSentinel: mkJ(), x402: { payTo: "", priceUsdc: 0.02 } };
    const badVer = await handleWeb(new Request("https://w.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "1.0", id: 1, method: "ping" }),
    }), opts);
    expect(badVer.status).toBe(400);
    expect(((await badVer.json()) as any).error.code).toBe(-32600);

    const badNotifId = await handleWeb(new Request("https://w.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "notifications/initialized" }),
    }), opts);
    expect(badNotifId.status).toBe(400);
    expect(((await badNotifId.json()) as any).error.code).toBe(-32600);

    const uiHtml = await (await handleWeb(new Request("https://w.test/"), opts)).text();
    expect(uiHtml).toContain("URLSearchParams(location.search).get('demo')==='1'");
    expect(uiHtml).toContain("Risk telemetry unavailable (no indexed Solana pool)");
    const scriptBody = uiHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(() => new Function(scriptBody)).not.toThrow();
  });
});
