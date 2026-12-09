import { CoinGeckoClient } from "./coingecko.js";
import { DEFAULT_SOLANA_RPC_ENDPOINTS, SolanaRpc } from "./solana.js";
import { Sentinel } from "./agent.js";
import { fixtureFetch, FIXTURE_MINTS, JUPITER_FIXTURE_TABLE } from "./fixtures.js";
import { JupiterClient, jupiterFixtureFetch } from "./jupiter.js";
import { createApp } from "./server.js";
import { normalizePriceUsdc } from "./x402.js";

function build(offline: boolean) {
  const f = offline ? fixtureFetch : undefined;
  const e = process.env;
  return new Sentinel({
    cg: new CoinGeckoClient({
      apiKey: e.COINGECKO_API_KEY || undefined,
      plan: e.COINGECKO_PLAN === "pro" ? "pro" : "demo",
      fetchFn: f,
      ...(offline ? { defaultDataSource: "offline-fixture" as const, dexFallback: false } : {}),
    }),
    rpc: new SolanaRpc(e.SOLANA_RPC_URL ? [e.SOLANA_RPC_URL, ...DEFAULT_SOLANA_RPC_ENDPOINTS] : DEFAULT_SOLANA_RPC_ENDPOINTS, f),
    jupiter: new JupiterClient({ baseUrl: e.JUPITER_QUOTE_URL || undefined, fetchFn: offline ? jupiterFixtureFetch(JUPITER_FIXTURE_TABLE) : undefined }),
  });
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline") || process.env.OFFLINE === "1";
  const json = args.includes("--json");
  const rest = args.filter((a) => !a.startsWith("--"));
  const [cmd, target] = rest;
  const s = build(offline);
  if (cmd === "analyze" && target) {
    const d = await s.analyze(target, args.includes("--premium") ? "premium" : "free");
    console.log(json ? JSON.stringify(d, null, 2) : d.markdown);
  } else if (cmd === "why-moved" && target) {
    const w = await s.explainMove(target);
    console.log(json ? JSON.stringify(w, null, 2) : w.markdown);
  } else if (cmd === "price-check" && target) {
    const amt = rest[2] !== undefined ? Number(rest[2]) : undefined;
    const p = await s.checkSwapPrice(target, amt);
    console.log(json ? JSON.stringify(p, null, 2) : p.markdown);
  } else if (cmd === "compare" && target) {
    const c = await s.compare(target.split(","));
    console.log(json ? JSON.stringify(c, null, 2) : c.markdown);
  } else if (cmd === "scan") {
    const mode = args.includes("--megafilter") ? "megafilter" : "all";
    const r = await s.scan(Number(target ?? 10), 1_000, { mode });
    if (json) console.log(JSON.stringify(r, null, 2));
    else { console.log(`Solana long-tail scan (${r.mode}) - ${r.attribution}`); for (const x of r.results) console.log(`${x.name.padEnd(14)} risk ${String(x.riskScore).padStart(3)} ${x.level.padEnd(8)} opp ${String(x.opportunity).padStart(3)}  ${x.mint}`); }
  } else if (cmd === "serve") {
    const e = process.env;
    const app = createApp({ sentinel: s, x402: { payTo: (e.X402_PAY_TO ?? "").trim(), priceUsdc: normalizePriceUsdc(e.X402_PRICE_USDC), facilitatorUrl: e.X402_FACILITATOR_URL?.trim() || undefined, devMode: e.X402_DEV_MODE === "1" } });
    const port = Number(e.PORT ?? 8787);
    app.listen(port, () => console.log(`listening on :${port} (${offline ? "offline fixtures" : "live"}) - Data by CoinGecko API`));
  } else {
    console.log(`usage: cli <analyze <mint|query> [--premium] | why-moved <mint|query> | price-check <mint|query> [amountUsd] | compare <m1,m2,...> | scan [n] [--megafilter] | serve> [--offline] [--json]\noffline fixture mints:\n  ${Object.entries(FIXTURE_MINTS).map(([k, v]) => `${k}: ${v}`).join("\n  ")}`);
    process.exitCode = 1;
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
