import { describe, it, expect } from "vitest";
import type { AddressInfo } from "node:net";
import { CoinGeckoClient, parsePool } from "../src/coingecko.js";
import { SolanaRpc, isSolanaAddress } from "../src/solana.js";
import { Sentinel } from "../src/agent.js";
import { scoreRisk } from "../src/risk.js";
import { fixtureFetch, FIXTURE_MINTS } from "../src/fixtures.js";
import { createApp } from "../src/server.js";
import { handleWeb } from "../src/app.js";
import { paymentRequirements, SOLANA_MAINNET, verifyPayment } from "../src/x402.js";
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
    const again = scoreRisk(rug.pool!, rug.mintInfo, Date.parse(rug.generatedAt));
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
  it("mcp tools/list and tools/call", async () => {
    await withServer({ payTo: "", priceUsdc: 0.02 }, async (b) => {
      const post = (body: unknown) => fetch(`${b}/mcp`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
      expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools).toHaveLength(2);
      const c = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "analyze_token", arguments: { target: FIXTURE_MINTS.solid } } });
      expect(c.result.content[0].text).toContain("Data by CoinGecko API");
      expect((await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bad" } })).error.code).toBe(-32602);
    });
  });
});

import { JupiterClient, jupiterFixtureFetch, exitFlag, summarizeExit } from "../src/jupiter.js";
import { buildAttestation, decisionDigest, MEMO_PROGRAM_ID, canonicalJson } from "../src/memo.js";
import { JUPITER_FIXTURE_TABLE } from "../src/fixtures.js";

const mkJ = () => new Sentinel({ cg: new CoinGeckoClient({ fetchFn: fixtureFetch }), rpc: new SolanaRpc(undefined, fixtureFetch), jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch(JUPITER_FIXTURE_TABLE) }), now: () => new Date("2026-12-05T00:00:00Z") });

describe("jupiter exit liquidity", () => {
  it("healthy token has low slippage and no exit flag", async () => {
    const d = await mkJ().analyze(FIXTURE_MINTS.solid);
    expect(d.exitLiquidity?.status).toBe("ok");
    expect(d.exitLiquidity!.worstSlippagePct!).toBeLessThan(15);
    expect(d.risk!.flags.map((f) => f.code)).not.toContain("EXIT_SLIPPAGE");
    expect(d.markdown).toContain("Real exit liquidity");
  });
  it("thin real depth (paper liquidity) raises EXIT_SLIPPAGE", async () => {
    const d = await mkJ().analyze(FIXTURE_MINTS.wash);
    expect(d.exitLiquidity?.status).toBe("illiquid");
    expect(d.exitLiquidity!.probes).toHaveLength(2);
    expect(d.risk!.flags.map((f) => f.code)).toContain("EXIT_SLIPPAGE");
  });
  it("no route yields NO_EXIT_ROUTE flag", () => {
    const x = summarizeExit([{ sellUsd: 500, route: false, outUsd: null, slippagePct: null, priceImpactPct: null, error: "HTTP 400" }]);
    expect(x.status).toBe("no_route");
    expect(exitFlag(x)?.code).toBe("NO_EXIT_ROUTE");
  });
  it("timeouts/failures never throw and add no flag", async () => {
    const j = new JupiterClient({ fetchFn: (async () => { throw new Error("timeout"); }) as typeof fetch });
    const x = await j.simulateExit(FIXTURE_MINTS.solid, 6, 0.42);
    expect(x.status).toBe("unavailable");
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
      expect(html).not.toMatch(/https?:\/\/(?!127)/);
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
  it("GET / html renders picks quick buttons", async () => {
    const html = await (await handleWeb(new Request("https://w.test/"), { sentinel: mk(), x402: { payTo: "", priceUsdc: 0.02 } })).text();
    expect(html).toContain('id="picks"');
    expect(html).toContain("renderPicks");
    expect(html).toContain("slice(0,6)");
  });
});
