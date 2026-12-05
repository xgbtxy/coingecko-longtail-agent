import http from "node:http";
import { ATTRIBUTION } from "./types.js";
import type { Sentinel } from "./agent.js";
import { paymentRequirements, verifyPayment, type X402Config } from "./x402.js";

export interface ServerOpts { sentinel: Sentinel; x402: Omit<X402Config, "resource"> }

const TOOLS = [
  { name: "analyze_token", description: "Free Solana long-tail risk summary (mint or query). Data by CoinGecko API", inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] } },
  { name: "scan_longtail", description: "Scan new/trending Solana pools ranked by risk-adjusted opportunity. Data by CoinGecko API", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
];

function freeView(d: Awaited<ReturnType<Sentinel["analyze"]>>) {
  // free tier: summary only (no markdown dossier / flags detail / premium notes)
  return { attribution: ATTRIBUTION, mode: "free", mint: d.mint, name: d.pool?.name ?? null, riskScore: d.risk?.score ?? null, level: d.risk?.level ?? null, verdict: d.verdict,
    topFlags: (d.risk?.flags ?? []).slice(0, 3).map((f) => f.code), exitStatus: d.exitLiquidity?.status ?? null, decisionDigest: d.attestation?.decisionDigest ?? null, upgrade: "GET /premium/analyze?q=<mint> with X-PAYMENT (Solana USDC x402)" };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Solana Long-Tail Sentinel - Data by CoinGecko API</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b0f14;color:#d6e2ee;font:14px/1.5 ui-monospace,Consolas,monospace}
header,footer{padding:14px 20px;background:#111821;border-bottom:1px solid #1f2b38}footer{border-top:1px solid #1f2b38;border-bottom:0;margin-top:24px;text-align:center;color:#8aa0b6}
h1{margin:0;font-size:18px;color:#7cf0b0}.attr{color:#f5c542;font-weight:bold}main{max-width:960px;margin:0 auto;padding:20px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}input[type=text]{flex:1;min-width:260px;background:#0f1620;color:#d6e2ee;border:1px solid #2a3b4d;padding:8px;border-radius:6px}
button{background:#1b2a3a;color:#d6e2ee;border:1px solid #2f4760;padding:8px 14px;border-radius:6px;cursor:pointer}button:hover{background:#25405a}
pre{background:#070a0e;border:1px solid #1f2b38;border-radius:6px;padding:14px;white-space:pre-wrap;word-break:break-word;min-height:200px}label{color:#8aa0b6}
</style></head><body><header><h1>&gt; Solana Long-Tail Sentinel</h1><div class="attr">Data by CoinGecko API</div></header><main>
<div class="row"><input id="q" type="text" placeholder="Solana mint address or token name" autocomplete="off"></div>
<div class="row"><button id="scan">/scan</button><button id="analyze">/analyze</button><button id="premium">/premium/analyze</button>
<label><input id="dev" type="checkbox"> send dev-paid header (needs X402_DEV_MODE=1)</label></div>
<pre id="out">Enter a mint (or click /scan) to run the agent. Free tier returns a risk summary; premium returns the full dossier with Jupiter exit-liquidity simulation and an unsigned Solana Memo attestation.</pre>
</main><footer>Data by CoinGecko API - heuristic analysis, not financial advice. Read-only: the agent never holds keys.</footer>
<script>
const out=document.getElementById('out'),q=document.getElementById('q');
async function run(path,headers){out.textContent='Running '+path+' ...';
try{const r=await fetch(path,{headers:headers||{}});const t=await r.text();let j;try{j=JSON.parse(t)}catch(e){}
let s=j&&typeof j.markdown==='string'?j.markdown+'\\n\\n--- JSON ---\\n'+JSON.stringify(Object.assign({},j,{markdown:undefined}),null,2):(j?JSON.stringify(j,null,2):t);
out.textContent='HTTP '+r.status+'\\n'+s}catch(e){out.textContent='Error: '+e.message}}
document.getElementById('scan').onclick=function(){run('/scan?limit=10')};
document.getElementById('analyze').onclick=function(){run('/analyze?q='+encodeURIComponent(q.value.trim()))};
document.getElementById('premium').onclick=function(){run('/premium/analyze?q='+encodeURIComponent(q.value.trim()),document.getElementById('dev').checked?{'x-payment':'dev-paid'}:{})};
</script></body></html>`;

export function createApp(o: ServerOpts) {
  const send = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body));
  };
  return http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && u.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return void res.end(PAGE); }
      if (u.pathname === "/health") return send(res, 200, { ok: true, attribution: ATTRIBUTION });
      if (req.method === "GET" && u.pathname === "/analyze") {
        const q = u.searchParams.get("q"); if (!q) return send(res, 400, { error: "q required" });
        return send(res, 200, freeView(await o.sentinel.analyze(q, "free")));
      }
      if (req.method === "GET" && u.pathname === "/scan") {
        return send(res, 200, await o.sentinel.scan(Number(u.searchParams.get("limit") ?? 10)));
      }
      if (req.method === "GET" && u.pathname === "/premium/analyze") {
        const q = u.searchParams.get("q"); if (!q) return send(res, 400, { error: "q required" });
        const cfg: X402Config = { ...o.x402, resource: u.pathname + u.search };
        const hdr = req.headers["x-payment"];
        if (!(await verifyPayment(Array.isArray(hdr) ? hdr[0] : hdr, cfg))) {
          if (!cfg.payTo) return send(res, 503, { error: "premium paywall not configured (X402_PAY_TO)" });
          return send(res, 402, paymentRequirements(cfg));
        }
        return send(res, 200, await o.sentinel.analyze(q, "premium"));
      }
      if (req.method === "POST" && u.pathname === "/mcp") {
        let raw = ""; for await (const c of req) raw += c;
        const m = JSON.parse(raw || "{}");
        const reply = (result: unknown) => send(res, 200, { jsonrpc: "2.0", id: m.id ?? null, result });
        if (m.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "coingecko-longtail-agent", version: "0.1.0" } });
        if (m.method === "tools/list") return reply({ tools: TOOLS });
        if (m.method === "tools/call") {
          const a = m.params?.arguments ?? {};
          const out = m.params?.name === "scan_longtail" ? await o.sentinel.scan(Number(a.limit ?? 10))
            : m.params?.name === "analyze_token" ? freeView(await o.sentinel.analyze(String(a.target ?? ""), "free")) : null;
          if (!out) return send(res, 200, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32602, message: "unknown tool" } });
          return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
        }
        return send(res, 200, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32601, message: "method not found" } });
      }
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, 500, { error: e instanceof Error ? e.message : String(e), attribution: ATTRIBUTION });
    }
  });
}
