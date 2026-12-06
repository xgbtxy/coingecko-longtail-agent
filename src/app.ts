import { ATTRIBUTION, SOLANA_USDC_MINT } from "./types.js";
import type { Sentinel } from "./agent.js";
import { FIXTURE_MINTS } from "./fixtures.js";
import { paymentRequiredResponse, paymentRequirements, SOLANA_MAINNET, verifyPayment, type X402Config } from "./x402.js";

export interface ServerOpts {
  sentinel: Sentinel;
  demoSentinel?: Sentinel;
  x402: Omit<X402Config, "resource">;
}

const TOOLS = [
  { name: "analyze_token", description: "Free Solana long-tail risk summary (mint or query). Data by CoinGecko API", inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] } },
  { name: "scan_longtail", description: "Scan new/trending Solana pools ranked by risk-adjusted opportunity. Data by CoinGecko API", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
];

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
};

async function withRateLimitFallback<T>(
  live: () => Promise<T>,
  demo?: () => Promise<T>,
): Promise<T & { fallbackNotice?: string }> {
  try {
    return (await live()) as T & { fallbackNotice?: string };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (demo && /HTTP (401|403|429)/.test(msg)) {
      const out = (await demo()) as T & { fallbackNotice?: string };
      return { ...out, fallbackNotice: `Upstream keyless rate-limit (${msg}); showing deterministic fixture sample` };
    }
    throw e;
  }
}

function freeView(d: Awaited<ReturnType<Sentinel["analyze"]>>) {
  return {
    attribution: ATTRIBUTION, mode: "free", mint: d.mint, name: d.pool?.name ?? null,
    riskScore: d.risk?.score ?? null, level: d.risk?.level ?? null, verdict: d.verdict,
    topFlags: (d.risk?.flags ?? []).slice(0, 3).map((f) => f.code),
    exitStatus: d.exitLiquidity?.status ?? null,
    decisionDigest: d.attestation?.decisionDigest ?? null,
    upgrade: "GET /premium/analyze?q=<mint> with X-PAYMENT (Solana USDC x402)",
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Solana Long-Tail Sentinel - Data by CoinGecko API</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b0f14;color:#d6e2ee;font:14px/1.5 ui-monospace,Consolas,monospace}
header,footer{padding:14px 20px;background:#111821;border-bottom:1px solid #1f2b38}footer{border-top:1px solid #1f2b38;border-bottom:0;margin-top:24px;text-align:center;color:#8aa0b6}
h1{margin:0;font-size:18px;color:#7cf0b0}.attr{color:#f5c542;font-weight:bold}main{max-width:960px;margin:0 auto;padding:20px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}input[type=text]{flex:1;min-width:260px;background:#0f1620;color:#d6e2ee;border:1px solid #2a3b4d;padding:8px;border-radius:6px}
button{background:#1b2a3a;color:#d6e2ee;border:1px solid #2f4760;padding:8px 14px;border-radius:6px;cursor:pointer}button:hover{background:#25405a}
pre{background:#070a0e;border:1px solid #1f2b38;border-radius:6px;padding:14px;white-space:pre-wrap;word-break:break-word;min-height:220px}label{color:#8aa0b6}
</style></head><body><header><h1>&gt; Solana Long-Tail Sentinel</h1><div class="attr">Data by CoinGecko API</div></header><main>
<div class="row"><input id="q" type="text" placeholder="Solana mint address or token name" autocomplete="off">
<button id="fillRug" type="button">Fixture: RUGGY</button><button id="fillOk" type="button">Fixture: SOLID</button></div>
<div class="row"><button id="scan">/scan</button><button id="analyze">/analyze</button><button id="premium">/premium/analyze</button>
<label><input id="demo" type="checkbox"> offline fixture mode (?demo=1)</label>
<label><input id="dev" type="checkbox"> send dev-paid header (X402_DEV_MODE=1)</label></div>
<div id="picks" class="row"></div>
<pre id="out">Click /scan or pick a Fixture mint above to run the agent. Free tier returns a risk summary; /premium/analyze enforces Solana USDC x402 and returns the full dossier with Jupiter exit-liquidity simulation and an unsigned Solana Memo v2 attestation.</pre>
</main><footer>Data by CoinGecko API - heuristic analysis, not financial advice. Read-only: the agent never holds keys.</footer>
<script>
const out=document.getElementById('out'),q=document.getElementById('q'),demo=document.getElementById('demo');
function withDemo(p){return demo.checked?(p+(p.includes('?')?'&':'?')+'demo=1'):p}
async function run(path,headers){const u=withDemo(path);out.textContent='Running '+u+' ...';
try{const r=await fetch(u,{headers:headers||{}});const t=await r.text();let j;try{j=JSON.parse(t)}catch(e){}
let s=j&&typeof j.markdown==='string'?j.markdown+'\\n\\n--- JSON ---\\n'+JSON.stringify(Object.assign({},j,{markdown:undefined}),null,2):(j?JSON.stringify(j,null,2):t);
if(j&&Array.isArray(j.results))renderPicks(j.results);out.textContent='HTTP '+r.status+'\\n'+s}catch(e){out.textContent='Error: '+e.message}}
function renderPicks(rs){const box=document.getElementById('picks');box.textContent='';rs.slice(0,6).forEach(function(x){const b=document.createElement('button');b.type='button';b.className='pick';b.textContent=x.name+' ['+x.riskScore+']';b.onclick=function(){q.value=x.mint;run('/analyze?q='+encodeURIComponent(x.mint))};box.appendChild(b)})}
document.getElementById('fillRug').onclick=function(){q.value='${FIXTURE_MINTS.rug}';demo.checked=true};
document.getElementById('fillOk').onclick=function(){q.value='${FIXTURE_MINTS.solid}';demo.checked=true};
document.getElementById('scan').onclick=function(){run('/scan?limit=10')};
document.getElementById('analyze').onclick=function(){run('/analyze?q='+encodeURIComponent(q.value.trim()))};
document.getElementById('premium').onclick=function(){run('/premium/analyze?q='+encodeURIComponent(q.value.trim()),document.getElementById('dev').checked?{'x-payment':'dev-paid'}:{})};
</script></body></html>`;

function json(code: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json", ...CORS } });
}

export async function handleWeb(req: Request, o: ServerOpts): Promise<Response> {
  const u = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const sentinel = u.searchParams.get("demo") === "1" && o.demoSentinel ? o.demoSentinel : o.sentinel;
  try {
    if (req.method === "GET" && u.pathname === "/") {
      return new Response(PAGE, { status: 200, headers: { "content-type": "text/html; charset=utf-8", ...CORS } });
    }
    if (req.method === "GET" && u.pathname === "/favicon.ico") {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0b0f14"/><path d="M8 22l5-6 4 3 7-9" fill="none" stroke="#3ddc97" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      return new Response(svg, { status: 200, headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", ...CORS } });
    }
    if (req.method === "GET" && u.pathname === "/openapi.json") {
      const q = (name: string, d: string) => ({ name, in: "query", required: false, description: d, schema: { type: "string" } });
      const ok = { "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { attribution: { type: "string" } } } } } } };
      return json(200, {
        openapi: "3.1.0",
        info: {
          title: "CoinGecko Long-Tail Sentinel",
          version: "0.2.0",
          description: ATTRIBUTION,
          contact: { email: "xgbtxy@users.noreply.github.com" },
        },
        servers: [{ url: u.origin }],
        paths: {
          "/scan": { get: { summary: "Scan new/trending Solana pools and score risk", security: [], parameters: [q("limit", "max results"), q("demo", "1 = offline fixtures")], responses: ok } },
          "/analyze": { get: { summary: "Analyze a Solana token mint or query", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")], responses: ok } },
          "/premium/analyze": {
            get: {
              summary: "Premium analysis, paid via x402 v2 (USDC on Solana)",
              "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: o.x402.priceUsdc.toFixed(6) }, protocols: [{ x402: {} }] },
              parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")],
              responses: {
                "200": {
                  description: "Full due-diligence dossier with exit-liquidity simulation and Memo v2 attestation",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          attribution: { type: "string" },
                          mode: { type: "string" },
                          mint: { type: "string" },
                          verdict: { type: "string" },
                          risk: { type: "object" },
                          exitLiquidity: { type: "object" },
                          attestation: { type: "object" },
                          markdown: { type: "string" },
                        },
                        required: ["attribution", "mode", "mint", "verdict"],
                      },
                    },
                  },
                },
                "402": { description: "Payment required (x402 v2 Solana USDC)" },
              },
            },
          },
          "/mcp": { post: { summary: "MCP JSON-RPC endpoint (tools/list, tools/call)", security: [], requestBody: { content: { "application/json": { schema: { type: "object" } } } }, responses: ok } },
        },
        "x-attribution": ATTRIBUTION,
      });
    }
    if (u.pathname === "/health") return json(200, { ok: true, attribution: ATTRIBUTION });
    if (u.pathname === "/.well-known/x402") {
      return json(200, {
        x402Version: 2,
        service: "coingecko-longtail-agent",
        attribution: ATTRIBUTION,
        network: SOLANA_MAINNET,
        asset: SOLANA_USDC_MINT,
        payTo: o.x402.payTo || null,
        priceUsdc: String(o.x402.priceUsdc),
        endpoints: { freeScan: "/scan", freeAnalyze: "/analyze?q=<mint>", premiumDossier: "/premium/analyze?q=<mint>", mcp: "/mcp" },
      });
    }
    if (req.method === "GET" && u.pathname === "/analyze") {
      const q = u.searchParams.get("q");
      if (!q) return json(400, { error: "q required" });
      const d = await withRateLimitFallback(
        () => sentinel.analyze(q, "free"),
        o.demoSentinel ? () => o.demoSentinel!.analyze(q, "free") : undefined,
      );
      return json(200, { ...freeView(d), ...(d.fallbackNotice ? { fallbackNotice: d.fallbackNotice } : {}) });
    }
    if (req.method === "GET" && u.pathname === "/scan") {
      const lim = Number(u.searchParams.get("limit") ?? 10);
      return json(200, await withRateLimitFallback(
        () => sentinel.scan(lim),
        o.demoSentinel ? () => o.demoSentinel!.scan(lim) : undefined,
      ));
    }
    if (req.method === "GET" && u.pathname === "/premium/analyze") {
      const q = u.searchParams.get("q");
      if (!q) return json(400, { error: "q required" });
      const cfg: X402Config = { ...o.x402, resource: u.toString() };
      const hdr = req.headers.get("payment-signature") ?? req.headers.get("x-payment") ?? undefined;
      if (!(await verifyPayment(hdr, cfg))) {
        if (!cfg.payTo) return json(503, { error: "premium paywall not configured (X402_PAY_TO)" });
        return paymentRequiredResponse(cfg, CORS);
      }
      return json(200, await withRateLimitFallback(
        () => sentinel.analyze(q, "premium"),
        o.demoSentinel ? () => o.demoSentinel!.analyze(q, "premium") : undefined,
      ));
    }
    if (req.method === "POST" && u.pathname === "/mcp") {
      const m = JSON.parse((await req.text()) || "{}");
      const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: m.id ?? null, result });
      if (m.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "coingecko-longtail-agent", version: "0.2.0" } });
      if (m.method === "tools/list") return reply({ tools: TOOLS });
      if (m.method === "tools/call") {
        const a = m.params?.arguments ?? {};
        const out = m.params?.name === "scan_longtail"
          ? await withRateLimitFallback(() => sentinel.scan(Number(a.limit ?? 10)), o.demoSentinel ? () => o.demoSentinel!.scan(Number(a.limit ?? 10)) : undefined)
          : m.params?.name === "analyze_token"
            ? freeView(await withRateLimitFallback(() => sentinel.analyze(String(a.target ?? ""), "free"), o.demoSentinel ? () => o.demoSentinel!.analyze(String(a.target ?? ""), "free") : undefined))
            : null;
        if (!out) return json(200, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32602, message: "unknown tool" } });
        return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
      }
      return json(200, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32601, message: "method not found" } });
    }
    return json(404, { error: "not found" });
  } catch (e) {
    return json(500, { error: e instanceof Error ? e.message : String(e), attribution: ATTRIBUTION });
  }
}
