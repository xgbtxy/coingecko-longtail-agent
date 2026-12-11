import { ATTRIBUTION, SOLANA_USDC_MINT, type ScanMode } from "./types.js";
import { clampPriceCheckAmount, type Sentinel } from "./agent.js";
import { isValidMegafilterSort, VALID_MEGAFILTER_SORTS } from "./coingecko.js";
import { FIXTURE_MINTS } from "./fixtures.js";
import { MEMO_PROGRAM_ID } from "./memo.js";
import { buildUnsignedMemoTransaction, bytesEqual, decodeSolanaPubkey } from "./solana-tx.js";
import { normalizePriceUsdc, paymentRequiredResponse, settlementFailedResponse, settlePayment, SOLANA_MAINNET, verifyPaymentDetailed, type X402Config } from "./x402.js";

export const VERSION = "0.5.1";

const SUPPORTED_MCP_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_MCP_VERSION = "2025-06-18";
const MAX_QUERY_LEN = 128;
const MAX_POST_BODY_BYTES = 65_536;
const CTRL_CHARS = /[\x00-\x1f\x7f]/;

async function readBodyWithLimit(req: Request, maxBytes = MAX_POST_BODY_BYTES): Promise<{ ok: true; text: string } | { ok: false }> {
  const cl = req.headers.get("content-length");
  if (cl !== null && Number.isFinite(Number(cl)) && Number(cl) > maxBytes) {
    return { ok: false };
  }
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

const READONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export interface ServerOpts {
  sentinel: Sentinel;
  demoSentinel?: Sentinel;
  x402: Omit<X402Config, "resource">;
}

const TOOLS = [
  {
    name: "analyze_token",
    title: "Analyze Solana Long-Tail Token",
    description: "Analyze a Solana token by SPL mint address or search query, returning CoinGecko GT Trust Score, honeypot/dev-holding intel, wallet-level swap wash-trade forensics, 'Why Did It Move?' OHLCV catalyst summary, 3-tier Jupiter USDC exit-liquidity curve ($500 / $2,500 / $10,000), grounded source citations, and an unsigned Solana Memo v2 SHA-256 attestation. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description: "Solana SPL mint address (Base58) or token symbol/name search query",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "explain_price_move",
    title: "Explain Why Solana Token Moved",
    description: "Explain why a Solana token moved using CoinGecko Onchain hourly OHLCV candles, volume surge multiples, wallet-level swap order-flow forensics (net buy flow, ping-pong wash wallets, top trader dominance), and CoinGecko token intelligence, with every figure backed by explicit source citations. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description: "Solana SPL mint address (Base58) or token symbol/name search query",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "scan_longtail",
    title: "Scan Emerging Solana Pools",
    description: "Scan newly created, trending, or CoinGecko Analyst Pro megafilter Solana liquidity pools from CoinGecko Onchain, ranked by risk-adjusted opportunity score with pool TVL, 24h volume, and warning tags. Falls back to public pools or deterministic sample fixtures if upstream rate limits occur. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 10,
          description: "Maximum number of ranked Solana pools to return (1 to 50, default 10)",
        },
        mode: {
          type: "string",
          enum: ["all", "new", "trending", "megafilter"],
          default: "all",
          description: "Discovery mode: all (new + trending), new, trending, or CoinGecko Analyst Pro megafilter (/onchain/pools/megafilter)",
        },
        minReserveUsd: {
          type: "number",
          minimum: 0,
          maximum: 1000000000,
          default: 1000,
          description: "Minimum pool USD reserve liquidity filter (default 1000)",
        },
        minVolume24hUsd: {
          type: "number",
          minimum: 0,
          maximum: 1000000000,
          default: 0,
          description: "Minimum 24-hour USD volume filter (default 0)",
        },
        sort: {
          type: "string",
          enum: [...VALID_MEGAFILTER_SORTS],
          default: "h6_trending",
          description: "Sort order used by CoinGecko Analyst Pro megafilter mode",
        },
      },
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "compare_longtail_tokens",
    title: "Compare Solana Long-Tail Tokens",
    description: "Compare 2 to 5 Solana tokens side by side by structural safety score, wash-trade indicators, and real Jupiter USDC exit liquidity at $500, $2,500, and $10,000, returning a ranked matrix, recommendedPick with NO SAFE PICK guard, and highestRiskWarning. Returns an error if fewer than 2 or more than 5 distinct targets are supplied. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        targets: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          minItems: 2,
          maxItems: 5,
          description: "Array of 2 to 5 distinct Solana SPL mint addresses or search queries to compare",
        },
      },
      required: ["targets"],
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "check_swap_quote",
    title: "Pre-Trade Swap Price-Check Gate",
    description: "Pre-trade swap price-check gate for autonomous Solana trading agents: compares CoinGecko Onchain live spot USD price against a read-only Jupiter swap quote into USDC for amountUsd ($50 to $100,000, default $1,000), returning coingeckoSpotUsd, jupiterExecUsd, gapBps, priceImpactPct, SAFE/WARN/BLOCK verdict, reasons, grounded citations, and an unsigned Solana Memo v2 SHA-256 attestation. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description: "Solana SPL mint address (Base58) or token symbol/name search query",
        },
        amountUsd: {
          type: "number",
          minimum: 50,
          maximum: 100000,
          default: 1000,
          description: "Notional USD swap size to quote against Jupiter into Solana USDC (clamped 50..100000, default 1000)",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
];

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, X-PAYMENT, PAYMENT-SIGNATURE",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE",
};

export const ACTIONS_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids, X-Action-Version, X-Blockchain-Ids",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": "2.1.3",
  "X-Blockchain-Ids": SOLANA_MAINNET,
};

const VALID_SCAN_MODES = new Set<ScanMode>(["all", "new", "trending", "megafilter"]);

function isActionPath(pathname: string): boolean {
  return (
    pathname === "/actions.json"
    || pathname === "/icon.svg"
    || pathname.startsWith("/api/actions/")
    || pathname.startsWith("/attest/")
    || pathname === "/attest"
  );
}

function validateTarget(raw: string | null | undefined): { ok: true; value: string } | { ok: false; error: string } {
  const value = (raw ?? "").trim();
  if (!value) return { ok: false, error: "q required" };
  if (value.length > MAX_QUERY_LEN) return { ok: false, error: `query exceeds max length (${MAX_QUERY_LEN})` };
  if (CTRL_CHARS.test(value)) return { ok: false, error: "query contains invalid control characters" };
  return { ok: true, value };
}

function clampLimit(raw: unknown, def = 10, max = 50): number {
  if (raw === null || raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

async function withScanFallback<T extends Record<string, unknown>>(
  live: () => Promise<T>,
  demo?: () => Promise<T>,
): Promise<T & { fallbackNotice?: string }> {
  try {
    return (await live()) as T & { fallbackNotice?: string };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (demo && /HTTP (401|403|429|5\d\d)|network error/i.test(msg)) {
      const out = (await demo()) as T & { fallbackNotice?: string };
      return {
        ...out,
        dataSource: "offline-fixture",
        fallbackNotice: `All live upstreams unavailable (${msg}); showing deterministic fixture sample`,
      };
    }
    throw e;
  }
}

function freeView(d: Awaited<ReturnType<Sentinel["analyze"]>>) {
  return {
    attribution: ATTRIBUTION,
    dataSource: d.dataSource ?? "coingecko-onchain",
    ...(d.fallbackNotice ? { fallbackNotice: d.fallbackNotice } : {}),
    mode: "free" as const,
    mint: d.mint,
    name: d.pool?.name ?? null,
    priceUsd: d.pool?.priceUsd ?? null,
    liquidityUsd: d.pool?.liquidityUsd ?? null,
    fdvUsd: d.pool?.fdvUsd ?? null,
    volume24hUsd: d.pool?.volume24hUsd ?? null,
    riskScore: d.risk?.score ?? null,
    anomalyScore: d.risk?.anomalyScore ?? null,
    level: d.risk?.level ?? null,
    verdict: d.verdict,
    topFlags: (d.risk?.flags ?? []).slice(0, 3).map((f) => f.code),
    flags: d.risk?.flags ?? [],
    exitStatus: d.exitLiquidity?.status ?? null,
    worstSlippagePct: d.exitLiquidity?.worstSlippagePct ?? null,
    maxSafeExitUsd: d.exitLiquidity?.maxSafeExitUsd ?? null,
    paperVsRealRatio: d.exitLiquidity?.paperVsRealRatio ?? null,
    exitLiquidity: d.exitLiquidity ?? null,
    tokenIntel: d.tokenIntel ?? null,
    whyItMoved: d.whyItMoved ?? null,
    tradeForensics: d.tradeForensics ?? null,
    citations: d.citations ?? [],
    decisionDigest: d.attestation?.decisionDigest ?? null,
    attestation: d.attestation ?? null,
    upgrade: "GET /premium/analyze?q=<mint> with X-PAYMENT (Solana USDC x402)",
  };
}

function buildLlmsTxt(origin: string, payTo: string, priceUsdc: number): string {
  return [
    `# Solana Long-Tail Alpha & Risk Sentinel (v${VERSION})`,
    "",
    `> ${ATTRIBUTION}. Read-only, non-custodial Solana long-tail token due-diligence, CoinGecko Analyst Pro Megafilter discovery, Pre-Trade Swap Price-Check Gate, 3-tier Jupiter USDC exit-liquidity ($500 / $2,500 / $10,000), side-by-side comparison matrix, and Solana Actions / Blinks v2 unsigned Memo v2 attestation agent.`,
    "",
    "## HTTP Endpoints",
    `- \`GET ${origin}/scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000&limit=10\` — Discover Solana pools via CoinGecko Analyst Pro \`/onchain/pools/megafilter\` (or \`mode=all|new|trending\`) ranked by risk-adjusted opportunity.`,
    `- \`GET ${origin}/analyze?q=<mint|query>\` — Free risk summary, CoinGecko GT Trust Score, OHLCV "Why Did It Move?" brief, swap wash-trade forensics, 3-tier Jupiter exit-liquidity curve ($500/$2.5K/$10K), grounded \`citations[]\`, and unsigned Memo v2 attestation.`,
    `- \`GET ${origin}/why-moved?q=<mint|query>\` — Focused "Why Did It Move?" attribution from CoinGecko hourly OHLCV candles, volume surge multiple, and recent swap wallet forensics with traceable citations.`,
    `- \`GET ${origin}/price-check?q=<mint|query>&amountUsd=1000\` — Pre-trade swap price-check gate comparing CoinGecko spot USD vs live Jupiter USDC execution quote (\`gapBps\`, \`priceImpactPct\`, \`SAFE | WARN | BLOCK\` verdict, \`citations[]\`, and Memo v2 attestation).`,
    `- \`GET ${origin}/compare?q=<mint1>,<mint2>[,<mint3>...]\` — Side-by-side comparison matrix for 2-5 Solana tokens ranked by structural safety and real executable USDC depth, returning \`recommendedPick\` and \`highestRiskWarning\`.`,
    `- \`GET ${origin}/actions.json\`, \`GET/POST ${origin}/api/actions/attest?q=<mint>\` & \`GET/POST ${origin}/api/actions/price-check?q=<mint>&amountUsd=2500\` — Spec-compliant Solana Actions / Blinks v2 endpoints (\`X-Action-Version: 2.1.3\`) building unsigned Base64 Solana Legacy Memo v2 attestation transactions with zero server private keys.`,
    `- \`GET ${origin}/premium/analyze?q=<mint|query>\` — Full due-diligence dossier (cross-pool routing, SPL mint/holder telemetry, analyst notes, Markdown report) gated via x402 v2 Solana USDC.`,
    `- \`POST ${origin}/mcp\` — Streamable HTTP MCP JSON-RPC 2.0 server (\`initialize\`, \`notifications/initialized\`, \`ping\`, \`tools/list\`, \`tools/call\`, \`resources/list\`, \`prompts/list\`).`,
    `- \`GET ${origin}/.well-known/x402\` — Machine-readable x402 v2 service & payment discovery metadata.`,
    `- \`GET ${origin}/openapi.json\` — OpenAPI 3.1 specification (x402scan compatible).`,
    `- \`GET ${origin}/health\` — Service health & attribution probe.`,
    `  (Append \`?demo=1\` to \`/scan\`, \`/analyze\`, \`/why-moved\`, \`/price-check\`, \`/compare\`, \`/api/actions/attest\`, \`/api/actions/price-check\`, or \`/premium/analyze\` for deterministic offline fixture responses.)`,
    "",
    "## MCP Tools (`POST /mcp` — 5 Read-Only Annotated Tools)",
    "- `scan_longtail` — `{ limit?: number, mode?: 'all'|'new'|'trending'|'megafilter', minReserveUsd?: number, minVolume24hUsd?: number, sort?: string }`: Rank Solana pools via CoinGecko Pro megafilter or new/trending feeds.",
    "- `analyze_token` — `{ target: string }`: Inspect a Solana token mint or search query with GT Trust Score, OHLCV catalysts, swap forensics, 3-tier Jupiter exit probes, and source citations.",
    "- `explain_price_move` — `{ target: string }`: Cited 'Why Did It Move?' price & order-flow attribution from CoinGecko OHLCV + recent swap tape.",
    "- `compare_longtail_tokens` — `{ targets: string[] }`: Compare 2-5 Solana tokens side-by-side with safety/exitability ranking.",
    "- `check_swap_quote` — `{ target: string, amountUsd?: number }`: Pre-trade CoinGecko spot vs Jupiter USDC swap quote gate returning `gapBps` and `SAFE | WARN | BLOCK` verdict.",
    "",
    "## x402 v2 Solana USDC Payment Protocol",
    `- Protected Resource: \`GET ${origin}/premium/analyze?q=<mint>\``,
    `- Network (CAIP-2): \`${SOLANA_MAINNET}\``,
    `- Asset (SPL USDC): \`${SOLANA_USDC_MINT}\``,
    `- Price: \`${priceUsdc} USDC\` (\`${Math.round(priceUsdc * 1_000_000)}\` base units, 6 decimals)`,
    `- Recipient (\`payTo\`): \`${payTo || "configured via X402_PAY_TO"}\``,
    "- Flow: Unpaid GET returns HTTP `402` with base64 `PAYMENT-REQUIRED` header; resend with `PAYMENT-SIGNATURE` (or `X-PAYMENT`) header verified via facilitator `/verify` and settled via `/settle` (fail-closed) with a Base64 `PAYMENT-RESPONSE` settlement receipt header.",
    "",
    "## Security & Attribution",
    "- 100% Read-Only & Non-Custodial: The agent holds zero private keys and never signs or broadcasts transactions.",
    "- On-Chain Auditability: Emits unsigned Solana Memo v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) SHA-256 decision instructions.",
    `- Attribution: ${ATTRIBUTION}. Heuristic analysis only, not financial advice.`,
    "",
  ].join("\n");
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Zero-hallucination Solana due-diligence, Why-It-Moved OHLCV forensics, Pre-Trade Swap Price-Check Gate, Solana Actions/Blinks v2 &amp; x402 USDC MCP agent. Data by CoinGecko API."><meta property="og:title" content="Solana Long-Tail Sentinel v${VERSION} - Data by CoinGecko API"><meta property="og:description" content="8-Endpoint CoinGecko Analyst Pro Onchain discovery, 3-tier Jupiter USDC exit simulation, Pre-Trade Swap Gate, cited provenance &amp; unsigned Solana Actions/Blinks v2 Memo v2 transactions."><meta property="og:type" content="website"><meta name="twitter:card" content="summary"><title>Solana Long-Tail Sentinel v${VERSION} - Data by CoinGecko API</title><style>
:root{color-scheme:dark;--bg:#070b10;--panel:#0e151f;--panel2:#131d2a;--line:#1e2d3f;--fg:#dce7f3;--muted:#88a0b8;--green:#2ee59d;--amber:#f5c542;--orange:#ff8c42;--red:#ff4d6d;--cyan:#4ea8de}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 15% 0%,#112031 0%,var(--bg) 55%);color:var(--fg);font:13.5px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
header{padding:16px 22px;background:rgba(14,21,31,.92);border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px}
footer{padding:16px 22px;background:#0b1119;border-top:1px solid var(--line);margin-top:28px;text-align:center;color:var(--muted);font-size:12.5px}
h1{margin:0;font-size:18px;color:var(--green);letter-spacing:.3px}.sub{color:var(--muted);font-size:12px;margin-top:2px}
.badges{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.badge{padding:4px 10px;border-radius:999px;font-size:11.5px;border:1px solid var(--line);background:var(--panel2);color:var(--fg);text-decoration:none}
.attr{background:rgba(245,197,66,.13);border-color:rgba(245,197,66,.5);color:var(--amber);font-weight:700}
.badge-green{background:rgba(46,229,157,.1);border-color:rgba(46,229,157,.4);color:var(--green)}
main{max-width:1120px;margin:0 auto;padding:18px 20px}
.demo-strip{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:10px 12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;margin-bottom:12px}
.demo-strip .lbl{color:var(--amber);font-weight:700;font-size:12px;margin-right:4px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
input[type=text]{flex:1;min-width:260px;background:#0a1018;color:var(--fg);border:1px solid #293c52;padding:9px 11px;border-radius:6px;font:inherit}
input[type=text]:focus{outline:none;border-color:var(--green)}
button{background:#162435;color:var(--fg);border:1px solid #2b435e;padding:7px 13px;border-radius:6px;cursor:pointer;font:inherit;font-size:12.5px;transition:all .14s}
button:hover:not(:disabled){background:#20364f;border-color:#42678f}
button:disabled{opacity:.45;cursor:not-allowed}
.btn-cta{background:rgba(46,229,157,.14);border-color:rgba(46,229,157,.55);color:var(--green);font-weight:700}
.btn-cta:hover:not(:disabled){background:rgba(46,229,157,.24)}
.btn-warn{background:rgba(245,197,66,.13);border-color:rgba(245,197,66,.5);color:var(--amber);font-weight:700}
.btn-x402{background:rgba(78,168,222,.14);border-color:rgba(78,168,222,.55);color:#7cc6f5;font-weight:700}
label{color:var(--muted);font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer}
.toolbar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin:12px 0 10px}
.tabs{display:inline-flex;border:1px solid var(--line);border-radius:6px;overflow:hidden}
.tabs button{border:0;border-radius:0;background:var(--panel);padding:6px 13px}
.tabs button.active{background:#1f344d;color:var(--green);font-weight:700}
.status-pill{font-size:12px;color:var(--muted)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin-bottom:12px}
.card h2,.card h3{margin:0 0 10px;font-size:14px;color:#b8d0e8;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;margin-bottom:12px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-top:10px}
.kpi{background:#090e15;border:1px solid #1a2736;border-radius:6px;padding:8px 10px}
.kpi .k{font-size:11px;color:var(--muted);text-transform:uppercase}.kpi .v{font-size:15px;font-weight:700;margin-top:2px}
.lvl{display:inline-block;padding:3px 9px;border-radius:5px;font-weight:700;font-size:12px;letter-spacing:.4px}
.lvl-LOW{background:rgba(46,229,157,.16);color:var(--green);border:1px solid rgba(46,229,157,.45)}
.lvl-MEDIUM{background:rgba(245,197,66,.16);color:var(--amber);border:1px solid rgba(245,197,66,.45)}
.lvl-HIGH{background:rgba(255,140,66,.18);color:var(--orange);border:1px solid rgba(255,140,66,.5)}
.lvl-CRITICAL{background:rgba(255,77,109,.18);color:var(--red);border:1px solid rgba(255,77,109,.55)}
.lvl-UNKNOWN{background:#1a2430;color:var(--muted);border:1px solid #2f4054}
.meter{height:8px;background:#090e15;border-radius:99px;overflow:hidden;border:1px solid #1b2938;margin-top:6px}
.meter > span{display:block;height:100%;border-radius:99px}
.flags{display:flex;flex-direction:column;gap:6px}
.flag{display:flex;gap:8px;align-items:baseline;background:#090e15;border:1px solid #1a2736;padding:7px 10px;border-radius:6px;font-size:12.5px}
.flag-sev{font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:4px;text-transform:uppercase;white-space:nowrap}
.sev-high{background:rgba(255,77,109,.2);color:var(--red)}.sev-medium{background:rgba(245,197,66,.18);color:var(--amber)}.sev-low{background:rgba(78,168,222,.2);color:var(--cyan)}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{padding:8px 9px;border-bottom:1px solid #192636;text-align:left;vertical-align:middle}
th{color:var(--muted);font-size:11.5px;text-transform:uppercase;background:#0a1018}
tr:hover td{background:rgba(255,255,255,.02)}
.codebox{background:#070a0f;border:1px solid #1b2838;border-radius:6px;padding:10px;font-size:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;color:#bdd3ea}
pre#out{background:#070a0e;border:1px solid var(--line);border-radius:8px;padding:14px;white-space:pre-wrap;word-break:break-word;min-height:220px;margin:0}
.hidden{display:none!important}
.svg-wrap{background:#080d14;border:1px solid #1a2838;border-radius:6px;padding:8px;overflow-x:auto}
svg text{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
</style></head><body>
<header>
  <div>
    <h1>&gt; Solana Long-Tail Sentinel <span style="color:#88a0b8;font-size:13px">v${VERSION}</span></h1>
    <div class="sub">8-Endpoint CoinGecko Pro Megafilter · Pre-Trade Price-Check Gate · 3-Tier Jupiter Exit Curve · Solana Actions / Blinks v2</div>
  </div>
  <div class="badges">
    <span class="badge attr">Data by CoinGecko API</span>
    <span class="badge badge-green">0 Keys · Non-Custodial</span>
    <a class="badge" href="/actions.json">Actions / Blinks v2</a>
    <a class="badge" href="/.well-known/x402">x402 v2 USDC</a>
    <a class="badge" href="/openapi.json">OpenAPI 3.1</a>
    <a class="badge" href="/llms.txt">llms.txt</a>
  </div>
</header>
<main>
  <div class="demo-strip" style="border-color:rgba(46,229,157,.45);background:linear-gradient(90deg,rgba(19,29,42,.95),rgba(14,21,31,.95))">
    <span class="lbl" style="color:#2ee59d">JUDGE 3-MIN SHOWCASE:</span>
    <button id="btnMegaScan" class="btn-cta" type="button">1. Megafilter Live Scan</button>
    <button id="btnWhyMoved" class="btn-cta" type="button">2. Why-It-Moved + Wash Forensics</button>
    <button id="btnPriceCheckDemo" class="btn-warn" type="button">3. Pre-Trade Price Check ($2,500)</button>
    <button id="btnBlinkPreview" class="btn-cta" type="button">4. Solana Action / Blink Memo v2</button>
    <button id="btnInspect402" class="btn-x402" type="button">5. Inspect x402 402 Challenge &amp; 5-Tool MCP</button>
  </div>
  <div class="demo-strip">
    <span class="lbl">QUICK PRESETS:</span>
    <button id="btnLiveScan" type="button">Scan Live Solana Pools</button>
    <button id="liveBonk" class="btn-cta" type="button">Live: BONK</button>
    <button id="liveJup" class="btn-cta" type="button">Live: JUP</button>
    <button id="liveSol" class="btn-cta" type="button">Live: SOL</button>
    <button id="btnDemoCompare" class="btn-warn" type="button">Demo: RUGGY vs SOLID Compare</button>
    <button id="fillRug" type="button">Fixture: RUGGY</button>
    <button id="fillWash" type="button">Fixture: WASHY</button>
    <button id="fillOk" type="button">Fixture: SOLID</button>
    <label style="margin-left:auto"><input id="demo" type="checkbox"> offline fixture mode (?demo=1)</label>
    <label><input id="dev" type="checkbox"> dev-paid header (X402_DEV_MODE=1)</label>
  </div>
  <div class="row">
    <input id="q" type="text" placeholder="Solana mint, query, or 2-5 comma-separated mints for /compare" autocomplete="off">
    <select id="scanMode" style="background:#0a1018;color:var(--fg);border:1px solid #293c52;padding:8px 10px;border-radius:6px;font:inherit" aria-label="Scan Mode">
      <option value="megafilter">mode: megafilter (Pro)</option>
      <option value="all">mode: all (new+trending)</option>
      <option value="trending">mode: trending</option>
      <option value="new">mode: new</option>
    </select>
    <input id="amtUsd" type="text" value="2500" style="max-width:110px;min-width:90px" placeholder="USD size" aria-label="Swap USD Amount">
  </div>
  <div class="row">
    <button id="scan" type="button">/scan</button>
    <button id="analyze" type="button">/analyze</button>
    <button id="whyMovedBtn" type="button">/why-moved</button>
    <button id="priceCheckBtn" class="btn-warn" type="button">/price-check</button>
    <button id="compareBtn" type="button">/compare</button>
    <button id="blinkBtn" type="button">/api/actions/attest (Blink)</button>
    <button id="premium" type="button">/premium/analyze (x402)</button>
  </div>
  <div id="picks" class="row"></div>
  <div class="toolbar">
    <div class="tabs">
      <button id="tabVis" type="button" class="active">Visual Panel</button>
      <button id="tabRaw" type="button">Raw JSON + Markdown</button>
    </div>
    <div id="statusPill" class="status-pill">Ready · v${VERSION} · Data by CoinGecko API</div>
  </div>
  <div id="visual">
    <div class="card">
      <h2><span>Interactive Agent Terminal Ready (v${VERSION})</span><span class="badge attr">Data by CoinGecko API</span></h2>
      <div style="color:#9db4cc;margin-bottom:10px">Walk through the <b>Judge 3-Min Showcase</b> above: (1) screen Solana liquidity pools via <b>CoinGecko Analyst Pro Megafilter</b>, (2) trace <b>12h OHLCV Why-It-Moved &amp; ping-pong wash wallets</b>, (3) gate agent swaps with <b>Pre-Trade Price Check ($2,500)</b>, (4) preview &amp; test <b>Solana Actions / Blinks v2 unsigned Memo v2 transactions</b>, and (5) inspect <b>Solana USDC x402 v2 &amp; 5-Tool MCP</b>.</div>
      <div id="mcpBootBox"></div>
    </div>
  </div>
  <pre id="out" class="hidden">Click a One-Click Demo or /scan above to run the agent. Free tier returns risk + 3-tier Jupiter exit-liquidity simulation + Memo v2 attestation; /compare ranks 2-5 tokens side-by-side; /premium/analyze enforces Solana USDC x402.</pre>
</main>
<footer>Data by CoinGecko API - heuristic analysis, not financial advice. Read-only: the agent never holds keys. · <a href="https://glama.ai/mcp/connectors/io.github.xgbtxy/coingecko-longtail-agent" target="_blank" rel="noopener noreferrer" style="color:#7cc6f5">Glama MCP Connector</a> · <a href="https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319" target="_blank" rel="noopener noreferrer" style="color:#2ee59d">x402scan Verified</a></footer>
<script>
const out=document.getElementById('out'),vis=document.getElementById('visual'),q=document.getElementById('q'),demo=document.getElementById('demo'),dev=document.getElementById('dev'),statusPill=document.getElementById('statusPill');
const tabVis=document.getElementById('tabVis'),tabRaw=document.getElementById('tabRaw');
let viewMode='vis',selectedMints=new Set();
try{if(new URLSearchParams(location.search).get('demo')==='1')demo.checked=true}catch(e){}

function esc(v){return String(v==null?'':v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function fmtUsd(n){if(n==null||!Number.isFinite(Number(n)))return 'n/a';const x=Number(n);if(x>=1e6)return '$'+(x/1e6).toFixed(2)+'M';if(x>=1e3)return '$'+Math.round(x).toLocaleString('en-US');if(x>=1)return '$'+x.toFixed(2);if(x===0)return '$0';return '$'+x.toPrecision(3)}
function lvlColor(l){return l==='LOW'?'#2ee59d':l==='MEDIUM'?'#f5c542':l==='HIGH'?'#ff8c42':l==='CRITICAL'?'#ff4d6d':'#88a0b8'}
function setView(m){viewMode=m;tabVis.className=m==='vis'?'active':'';tabRaw.className=m==='raw'?'active':'';vis.classList.toggle('hidden',m!=='vis');out.classList.toggle('hidden',m!=='raw')}
tabVis.onclick=function(){setView('vis')};tabRaw.onclick=function(){setView('raw')};

function copyText(txt,btn){
  const flash=function(msg){const old=btn.textContent;btn.textContent=msg;setTimeout(function(){btn.textContent=old},1300)};
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){flash('Copied!')}).catch(function(){flash('Copy failed')});return}
  try{const ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();const ok=document.execCommand('copy');document.body.removeChild(ta);flash(ok?'Copied!':'Copy failed')}catch(e){flash('Copy failed')}
}

function mcpSnippet(){
  return JSON.stringify({mcpServers:{'coingecko-longtail-agent':{type:'streamable-http',url:location.origin+'/mcp'}}},null,2);
}

function renderMcpCard(){
  const cfg=mcpSnippet();
  const tools=['analyze_token','explain_price_move','scan_longtail (megafilter)','compare_longtail_tokens','check_swap_quote (Pre-Trade Gate)'];
  let pills='<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">';
  tools.forEach(function(t){pills+='<span class="badge badge-green">'+esc(t)+'</span>'});
  pills+='</div>';
  return '<div class="card"><h3><span>5-Tool Streamable HTTP MCP Config (Claude / Cursor / Autonomous Agents)</span><button type="button" class="copy-mcp">Copy MCP Config</button></h3>'+pills+'<div class="codebox">'+esc(cfg)+'</div></div>';
}

function bindCopyButtons(root){
  root.querySelectorAll('.copy-mcp').forEach(function(b){b.onclick=function(){copyText(mcpSnippet(),b)}});
  root.querySelectorAll('[data-copy]').forEach(function(b){b.onclick=function(){copyText(b.getAttribute('data-copy')||'',b)}});
}
document.getElementById('mcpBootBox').innerHTML=renderMcpCard();bindCopyButtons(document.getElementById('mcpBootBox'));

function withDemo(p){return demo.checked?(p+(p.includes('?')?'&':'?')+'demo=1'):p}

function buildSlippageSvg(liqUsd,x){
  const probes=(x&&Array.isArray(x.probes))?x.probes:[];
  const tiers=[500,2500,10000];
  const paper=Number(liqUsd||0);
  const implied=x&&x.impliedRealLiquidityUsd!=null?Number(x.impliedRealLiquidityUsd):(x&&x.paperVsRealRatio&&x.paperVsRealRatio>0?paper/x.paperVsRealRatio:0);
  const maxLiq=Math.max(1,paper,implied);
  const pH=Math.max(4,Math.round((paper/maxLiq)*118));
  const rH=Math.max(4,Math.round((implied/maxLiq)*118));
  const ratio=x&&x.paperVsRealRatio!=null?Number(x.paperVsRealRatio):null;
  const rCol=ratio&&ratio>=2?'#ff4d6d':'#2ee59d';
  let s='<div class="svg-wrap"><svg viewBox="0 0 680 212" width="100%" height="212" role="img" aria-label="Paper Liquidity vs Real Jupiter Exit Slippage">';
  s+='<rect x="0" y="0" width="680" height="212" fill="#080d14"/>';
  s+='<text x="16" y="20" fill="#b8d0e8" font-size="11.5" font-weight="bold">PAPER vs EXECUTABLE DEPTH</text>';
  s+='<line x1="16" y1="166" x2="232" y2="166" stroke="#24364b" stroke-width="1"/>';
  s+='<rect x="38" y="'+(166-pH)+'" width="62" height="'+pH+'" rx="4" fill="#4ea8de"/>';
  s+='<text x="69" y="'+(160-pH)+'" fill="#dce7f3" font-size="11" text-anchor="middle">'+esc(fmtUsd(paper))+'</text>';
  s+='<text x="69" y="183" fill="#88a0b8" font-size="10.5" text-anchor="middle">Paper Liq</text>';
  s+='<rect x="136" y="'+(166-rH)+'" width="62" height="'+rH+'" rx="4" fill="'+rCol+'"/>';
  s+='<text x="167" y="'+(160-rH)+'" fill="'+rCol+'" font-size="11" text-anchor="middle">'+esc(x&&x.status==='unavailable'?'n/a':fmtUsd(implied))+'</text>';
  s+='<text x="167" y="183" fill="#88a0b8" font-size="10.5" text-anchor="middle">Real Depth</text>';
  if(ratio!=null){s+='<text x="118" y="202" fill="'+(ratio>=2?'#ff4d6d':'#2ee59d')+'" font-size="11" font-weight="bold" text-anchor="middle">'+(ratio>=2?'Paper/Real '+ratio.toFixed(1)+'x TRAP':'Paper/Real '+ratio.toFixed(2)+'x OK')+'</text>'}
  s+='<line x1="252" y1="14" x2="252" y2="198" stroke="#1b2a3b" stroke-dasharray="3,3"/>';
  s+='<text x="272" y="20" fill="#b8d0e8" font-size="11.5" font-weight="bold">JUPITER EXIT SLIPPAGE CURVE ($500 / $2.5K / $10K -> USDC)</text>';
  s+='<line x1="272" y1="166" x2="660" y2="166" stroke="#24364b" stroke-width="1"/>';
  const y15=166-Math.round(0.15*120);
  s+='<line x1="272" y1="'+y15+'" x2="660" y2="'+y15+'" stroke="#f5c542" stroke-width="1" stroke-dasharray="4,4"/>';
  s+='<text x="658" y="'+(y15-4)+'" fill="#f5c542" font-size="10" text-anchor="end">15% safe threshold</text>';
  tiers.forEach(function(t,idx){
    const p=probes.find(function(k){return k.sellUsd===t})||probes[idx];
    const bx=305+idx*118;
    const lbl=t>=1000?'$'+(t/1000)+'K':'$'+t;
    if(!p||!p.route){
      const noR=p&&p.error&&/400|404|route/i.test(p.error);
      const bh=noR?120:24;
      const col=noR?'#ff4d6d':'#5b7088';
      s+='<rect x="'+bx+'" y="'+(166-bh)+'" width="68" height="'+bh+'" rx="4" fill="'+col+'" fill-opacity="0.35" stroke="'+col+'"/>';
      s+='<text x="'+(bx+34)+'" y="'+(160-bh)+'" fill="'+col+'" font-size="10.5" font-weight="bold" text-anchor="middle">'+(noR?'NO ROUTE':'UNAVAIL')+'</text>';
      s+='<text x="'+(bx+34)+'" y="183" fill="#dce7f3" font-size="11" text-anchor="middle">Sell '+lbl+'</text>';
    }else{
      const sl=Math.min(100,Math.max(0,Number(p.slippagePct||0)));
      const bh=Math.max(4,Math.round((sl/100)*120));
      const col=sl<=15?'#2ee59d':sl<=40?'#f5c542':'#ff4d6d';
      s+='<rect x="'+bx+'" y="'+(166-bh)+'" width="68" height="'+bh+'" rx="4" fill="'+col+'"/>';
      s+='<text x="'+(bx+34)+'" y="'+(160-bh)+'" fill="'+col+'" font-size="11.5" font-weight="bold" text-anchor="middle">'+sl.toFixed(1)+'%</text>';
      s+='<text x="'+(bx+34)+'" y="183" fill="#dce7f3" font-size="11" text-anchor="middle">Sell '+lbl+'</text>';
      s+='<text x="'+(bx+34)+'" y="198" fill="#88a0b8" font-size="10" text-anchor="middle">-> '+esc(fmtUsd(p.outUsd))+'</text>';
    }
  });
  s+='</svg></div>';
  return s;
}

function buildOhlcvSvg(why){
  const cs=(why&&Array.isArray(why.candles))?why.candles:[];
  if(!cs.length)return '';
  const n=cs.length;
  let minP=Infinity,maxP=-Infinity,maxV=1;
  cs.forEach(function(c){if(c.low<minP)minP=c.low;if(c.high>maxP)maxP=c.high;if(c.volumeUsd>maxV)maxV=c.volumeUsd});
  const spanP=Math.max(1e-12,maxP-minP);
  const w=680,h=178,padL=24,padR=24,plotW=w-padL-padR;
  const step=n>1?plotW/(n-1):plotW;
  const bw=Math.max(10,Math.min(36,Math.floor(plotW/Math.max(1,n)*0.55)));
  let pts=[],bars='';
  cs.forEach(function(c,i){
    const cx=Math.round(padL+(n>1?i*step:plotW/2));
    const py=Math.round(112-((c.close-minP)/spanP)*76);
    pts.push(cx+','+py);
    const vh=Math.max(3,Math.round((c.volumeUsd/maxV)*34));
    const vCol=c.close>=c.open?'#2ee59d':'#ff4d6d';
    bars+='<rect x="'+(cx-Math.floor(bw/2))+'" y="'+(156-vh)+'" width="'+bw+'" height="'+vh+'" rx="2" fill="'+vCol+'" fill-opacity="0.45"/>';
  });
  const ret=why.returnWindowPct!=null?(why.returnWindowPct>=0?'+'+Number(why.returnWindowPct).toFixed(1)+'%':Number(why.returnWindowPct).toFixed(1)+'%'):'n/a';
  const surge=why.volumeSurgeRatio!=null?Number(why.volumeSurgeRatio).toFixed(2)+'x vol surge':'';
  let s='<div class="svg-wrap"><svg viewBox="0 0 '+w+' '+h+'" width="100%" height="'+h+'" role="img" aria-label="CoinGecko Hourly OHLCV Price and Volume Trajectory">';
  s+='<rect x="0" y="0" width="'+w+'" height="'+h+'" fill="#080d14"/>';
  s+='<text x="16" y="19" fill="#b8d0e8" font-size="11.5" font-weight="bold">COINGECKO '+n+'H OHLCV PRICE &amp; HOURLY VOLUME ('+esc(why.regime)+')</text>';
  s+='<text x="'+(w-16)+'" y="19" fill="'+(why.returnWindowPct>=0?'#2ee59d':'#ff4d6d')+'" font-size="11.5" font-weight="bold" text-anchor="end">'+esc(ret+(surge?' · '+surge:''))+'</text>';
  s+='<line x1="16" y1="118" x2="'+(w-16)+'" y2="118" stroke="#1b2a3b" stroke-dasharray="3,3"/>';
  s+='<line x1="16" y1="156" x2="'+(w-16)+'" y2="156" stroke="#24364b"/>';
  s+=bars;
  if(pts.length>1)s+='<polyline fill="none" stroke="#4ea8de" stroke-width="2.4" points="'+pts.join(' ')+'"/>';
  pts.forEach(function(pt){const xy=pt.split(',');s+='<circle cx="'+xy[0]+'" cy="'+xy[1]+'" r="3" fill="#7cc6f5"/>'});
  s+='<text x="16" y="171" fill="#88a0b8" font-size="10">Peak 1h Vol: '+esc(fmtUsd(why.peakHourVolumeUsd))+' · Median 1h Vol: '+esc(fmtUsd(why.medianHourVolumeUsd))+' · Range: '+(why.volatilityRangePct!=null?Number(why.volatilityRangePct).toFixed(1)+'%':'n/a')+'</text>';
  s+='</svg></div>';
  return s;
}

function renderWhyBlock(why,ti,tf){
  if(!why&&!ti&&!tf)return '';
  let h='<div class="card"><h3><span>Why Did It Move? &amp; CoinGecko Onchain Forensics</span><span class="badge attr">'+(why?esc(why.regime):'TELEMETRY')+'</span></h3>';
  if(why&&why.summary)h+='<div style="color:#dce7f3;margin-bottom:8px">'+esc(why.summary)+'</div>';
  h+='<div class="kpis" style="margin-bottom:10px">';
  h+='<div class="kpi"><div class="k">GT Trust Score</div><div class="v" style="color:'+(ti&&ti.gtScore!=null?(ti.gtScore<40?'#ff4d6d':'#2ee59d'):'#88a0b8')+'">'+(ti&&ti.gtScore!=null?Number(ti.gtScore).toFixed(1)+'/100':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Honeypot Check</div><div class="v" style="color:'+(ti&&ti.isHoneypot==='yes'?'#ff4d6d':ti&&ti.isHoneypot==='no'?'#2ee59d':'#f5c542')+'">'+esc(ti?ti.isHoneypot.toUpperCase():'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Dev Holding</div><div class="v" style="color:'+(ti&&ti.developerHoldingPct>=15?'#ff4d6d':'#dce7f3')+'">'+(ti&&ti.developerHoldingPct!=null?Number(ti.developerHoldingPct).toFixed(1)+'%':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Ping-Pong Wash Bots</div><div class="v" style="color:'+(tf&&tf.pingPongWallets>0?'#ff4d6d':'#2ee59d')+'">'+(tf?tf.pingPongWallets+' wallet(s)':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Top Trader Vol Share</div><div class="v" style="color:'+(tf&&tf.topWalletVolumeSharePct>45?'#ff4d6d':'#dce7f3')+'">'+(tf&&tf.topWalletVolumeSharePct!=null?Number(tf.topWalletVolumeSharePct).toFixed(1)+'%':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">1h Volume Surge</div><div class="v" style="color:'+(why&&why.volumeSurgeRatio>=2.5?'#f5c542':'#dce7f3')+'">'+(why&&why.volumeSurgeRatio!=null?Number(why.volumeSurgeRatio).toFixed(2)+'x':'n/a')+'</div></div>';
  h+='</div>';
  if(why&&why.candles&&why.candles.length)h+=buildOhlcvSvg(why);
  if(why&&Array.isArray(why.catalysts)&&why.catalysts.length){
    h+='<ul style="margin:10px 0 0;padding-left:18px;color:#b8d0e8;font-size:12.5px">';
    why.catalysts.forEach(function(c){h+='<li>'+esc(c)+'</li>'});
    h+='</ul>';
  }
  h+='</div>';
  return h;
}

function renderCitationsCard(cits){
  if(!Array.isArray(cits)||!cits.length)return '';
  let h='<div class="card"><h3><span>Grounded Source Citations ('+cits.length+' Verified API/RPC Traces · Zero Hallucination)</span><span class="badge badge-green">100% Cited</span></h3>';
  h+='<div style="overflow-x:auto"><table><thead><tr><th>ID</th><th>Metric</th><th>Value</th><th>Source</th><th>Endpoint &amp; Field Path</th></tr></thead><tbody>';
  cits.forEach(function(c){
    h+='<tr><td><code>'+esc(c.id)+'</code></td><td><b>'+esc(c.metric)+'</b></td><td><code>'+esc(String(c.value))+'</code></td><td>'+esc(c.source)+'</td><td style="font-size:11.5px;color:#88a0b8"><code>'+esc(c.endpoint)+'</code><br><code>'+esc(c.fieldPath)+'</code></td></tr>';
  });
  h+='</tbody></table></div></div>';
  return h;
}

function renderAnalyzeView(j){
  const hasRisk=j.risk!=null||j.riskScore!=null;
  const risk=j.risk||{score:j.riskScore,anomalyScore:j.anomalyScore,level:j.level,flags:j.flags||[]};
  const pool=j.pool||{name:j.name,liquidityUsd:j.liquidityUsd,fdvUsd:j.fdvUsd,volume24hUsd:j.volume24hUsd,priceUsd:j.priceUsd};
  const x=j.exitLiquidity||(j.exitStatus?{status:j.exitStatus,worstSlippagePct:j.worstSlippagePct,maxSafeExitUsd:j.maxSafeExitUsd,paperVsRealRatio:j.paperVsRealRatio,probes:[]}:null);
  const lvl=risk.level||'UNKNOWN';
  const sc=hasRisk&&risk.score!=null?Number(risk.score):null,an=hasRisk&&risk.anomalyScore!=null?Number(risk.anomalyScore):null;
  const safeExit=x&&x.maxSafeExitUsd!=null?fmtUsd(x.maxSafeExitUsd):'n/a';
  const ratio=x&&x.paperVsRealRatio!=null?Number(x.paperVsRealRatio):null;
  let h='';
  if(j.fallbackNotice)h+='<div class="card" style="border-color:#f5c542;color:#f5c542">'+esc(j.fallbackNotice)+'</div>';
  h+='<div class="card"><h2><span>'+esc(pool.name||j.mint)+' <span style="color:#88a0b8;font-weight:400;font-size:12px">('+esc(j.mode||'free')+' tier)</span></span><span class="lvl lvl-'+esc(lvl)+'">'+esc(lvl)+' · '+(sc!=null?sc+'/100':'n/a')+'</span></h2>';
  h+='<div style="color:#b8d0e8;margin-bottom:8px">'+esc(j.verdict||'')+'</div>';
  h+='<div style="font-size:11.5px;color:#88a0b8">Mint: <code>'+esc(j.mint)+'</code> <button type="button" data-copy="'+esc(j.mint)+'" style="padding:2px 8px;font-size:11px;margin-left:6px">Copy Mint</button></div>';
  h+='<div class="grid2" style="margin-top:10px;margin-bottom:4px"><div><div style="display:flex;justify-content:space-between;font-size:11.5px"><span>Structural Risk Score</span><b>'+(sc!=null?sc+' / 100':'n/a')+'</b></div><div class="meter"><span style="width:'+(sc!=null?Math.min(100,sc):0)+'%;background:'+lvlColor(lvl)+'"></span></div></div>';
  h+='<div><div style="display:flex;justify-content:space-between;font-size:11.5px"><span>Wash-Trade / Bot Anomaly</span><b>'+(an!=null?an+' / 100':'n/a')+'</b></div><div class="meter"><span style="width:'+(an!=null?Math.min(100,an):0)+'%;background:'+(an!=null&&an>=40?'#ff4d6d':'#4ea8de')+'"></span></div></div></div>';
  h+='<div class="kpis">';
  h+='<div class="kpi"><div class="k">Paper Liquidity</div><div class="v">'+esc(fmtUsd(pool.liquidityUsd))+'</div></div>';
  h+='<div class="kpi"><div class="k">Max Safe Exit (&lt;=15%)</div><div class="v" style="color:'+(x&&x.maxSafeExitUsd===0?'#ff4d6d':'#2ee59d')+'">'+esc(safeExit)+'</div></div>';
  h+='<div class="kpi"><div class="k">Worst Slippage ($10K)</div><div class="v" style="color:'+(x&&x.worstSlippagePct>15?'#ff4d6d':'#dce7f3')+'">'+(x&&x.worstSlippagePct!=null?Number(x.worstSlippagePct).toFixed(1)+'%':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Paper / Real Ratio</div><div class="v" style="color:'+(ratio&&ratio>=2?'#ff4d6d':'#2ee59d')+'">'+(ratio!=null?ratio.toFixed(2)+'x':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">24h Volume</div><div class="v">'+esc(fmtUsd(pool.volume24hUsd))+'</div></div>';
  h+='<div class="kpi"><div class="k">Price USD</div><div class="v">'+esc(fmtUsd(pool.priceUsd))+'</div></div>';
  h+='</div></div>';

  h+='<div class="card"><h3><span>Paper Liquidity vs Real Jupiter Exit Slippage ($500 / $2.5K / $10K)</span><span class="badge">'+(x?esc(x.status.toUpperCase()):'NO JUPITER DATA')+'</span></h3>'+buildSlippageSvg(pool.liquidityUsd,x)+'</div>';

  h+=renderWhyBlock(j.whyItMoved,j.tokenIntel,j.tradeForensics);

  const flags=Array.isArray(risk.flags)&&risk.flags.length?risk.flags:(Array.isArray(j.topFlags)?j.topFlags.map(function(c){return{code:c,severity:'high',message:'Flagged in free summary',points:0}}):[]);
  h+='<div class="card"><h3><span>Red Flags Evidence ('+(hasRisk||flags.length?flags.length:'n/a')+')</span><span class="badge attr">Data by CoinGecko API</span></h3>';
  if(!hasRisk&&!flags.length){h+='<div class="badge">Risk telemetry unavailable (no indexed Solana pool)</div>'}
  else if(!flags.length){h+='<div class="badge badge-green">0 Structural Red Flags Detected</div>'}
  else{h+='<div class="flags">';flags.forEach(function(f){h+='<div class="flag"><span class="flag-sev sev-'+esc(f.severity||'medium')+'">'+esc(f.severity||'flag')+(f.points?' +'+f.points:'')+'</span><b>'+esc(f.code)+'</b><span style="color:#9db4cc">'+esc(f.message||'')+'</span></div>'});h+='</div>'}
  h+='</div>';

  if(j.attestation&&j.attestation.instruction){
    const attJson=JSON.stringify(j.attestation.instruction,null,2);
    h+='<div class="card"><h3><span>Unsigned Solana Memo v2 Attestation (Zero Private Keys)</span><button type="button" data-copy="'+esc(attJson)+'">Copy Memo v2 JSON</button></h3>';
    h+='<div style="font-size:12px;color:#88a0b8;margin-bottom:6px">Program: <code>'+esc(j.attestation.instruction.programId)+'</code> · SHA-256 Digest: <code>'+esc(j.attestation.decisionDigest)+'</code></div>';
    h+='<div class="codebox">'+esc(attJson)+'</div></div>';
  }
  if(j.premium&&Array.isArray(j.premium.notes)){
    h+='<div class="card"><h3><span>Premium Analyst Notes (Unlocked via Solana USDC x402)</span></h3><ul style="margin:0;padding-left:18px">';
    j.premium.notes.forEach(function(n){h+='<li>'+esc(n)+'</li>'});h+='</ul></div>';
  }
  h+=renderCitationsCard(j.citations);
  h+=renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
}

function renderWhyMovedOnlyView(j){
  const lvl=j.level||'UNKNOWN';
  let h='';
  if(j.fallbackNotice)h+='<div class="card" style="border-color:#f5c542;color:#f5c542">'+esc(j.fallbackNotice)+'</div>';
  h+='<div class="card"><h2><span>Why Did It Move? — '+esc(j.name||j.mint)+'</span><span class="lvl lvl-'+esc(lvl)+'">'+esc(lvl)+' · '+(j.riskScore!=null?j.riskScore:'n/a')+'/100</span></h2>';
  h+='<div style="font-size:11.5px;color:#88a0b8">Mint: <code>'+esc(j.mint)+'</code> · Data Source: <code>'+esc(j.dataSource||'')+'</code> <button type="button" id="jumpFullAnalyze" style="padding:2px 8px;font-size:11px;margin-left:8px">Full Exit-Liquidity Dossier</button></div></div>';
  h+=renderWhyBlock(j.whyItMoved,j.tokenIntel,j.tradeForensics);
  h+=renderCitationsCard(j.citations);
  h+=renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
  const jb=document.getElementById('jumpFullAnalyze');
  if(jb)jb.onclick=function(){q.value=j.mint;run('/analyze?q='+encodeURIComponent(j.mint))};
}

function renderScanView(j){
  const rs=Array.isArray(j.results)?j.results:[];
  selectedMints=new Set();
  const isProMega=j.mode==='megafilter'&&j.dataSource==='coingecko-pro'&&!j.fallbackNotice;
  let h='';
  if(j.fallbackNotice)h+='<div class="card" style="border-color:#f5c542;color:#f5c542">'+esc(j.fallbackNotice)+'</div>';
  h+='<div class="card"><h2><span>Solana Long-Tail Pool Scan ('+rs.length+' pools)'+(j.dataSource?' <span class="badge">'+esc(j.dataSource)+'</span>':'')+(isProMega?' <span class="badge attr">Pro /onchain/pools/megafilter</span>':(j.mode?' <span class="badge">mode: '+esc(j.mode)+(j.fallbackNotice?' (fallback)':j.dataSource==='offline-fixture'?' (fixture)':'')+'</span>':''))+'</span><div style="display:flex;gap:8px;align-items:center"><button id="pickTop3" type="button">Select Top 3</button><button id="compareSelectedBtn" class="btn-warn" type="button" disabled>Compare Selected (0/4)</button></div></h2>';
  h+='<div style="color:#88a0b8;font-size:12px;margin-bottom:8px">Check 2 to 4 pools below and click <b>Compare Selected</b> to run side-by-side 3-tier Jupiter exit-liquidity comparison.</div>';
  h+='<div style="overflow-x:auto"><table><thead><tr><th>Pick</th><th>Pool</th><th>Risk Level</th><th>Anomaly</th><th>Paper Liq</th><th>24h Vol</th><th>24h &Delta;</th><th>Opportunity</th><th>Action</th></tr></thead><tbody>';
  rs.forEach(function(r){
    const chg=r.priceChange24hPct!=null?Number(r.priceChange24hPct):null;
    const chgStr=chg!=null?(chg>=0?'+'+chg.toFixed(1)+'%':chg.toFixed(1)+'%'):'n/a';
    const chgCol=chg==null?'#88a0b8':chg>=0?'#2ee59d':'#ff4d6d';
    h+='<tr><td><input type="checkbox" class="pool-chk" data-mint="'+esc(r.mint)+'"></td>';
    h+='<td><b>'+esc(r.name)+'</b><div style="font-size:11px;color:#88a0b8">'+esc(r.mint.slice(0,6)+'...'+r.mint.slice(-4))+'</div></td>';
    h+='<td><span class="lvl lvl-'+esc(r.level)+'">'+esc(r.level)+' ('+r.riskScore+')</span></td>';
    h+='<td>'+r.anomalyScore+'/100</td>';
    h+='<td>'+esc(fmtUsd(r.liquidityUsd))+'</td>';
    h+='<td>'+esc(fmtUsd(r.volume24hUsd))+'</td>';
    h+='<td style="color:'+chgCol+';font-weight:700">'+esc(chgStr)+'</td>';
    h+='<td><b>'+r.opportunity+'</b>/100</td>';
    h+='<td><div style="display:flex;gap:5px;flex-wrap:wrap"><button type="button" class="row-analyze" data-mint="'+esc(r.mint)+'">Analyze</button><button type="button" class="row-gate btn-warn" data-mint="'+esc(r.mint)+'">Swap Gate</button></div></td></tr>';
  });
  h+='</tbody></table></div></div>'+renderCitationsCard(j.citations)+renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
  const cmpBtn=document.getElementById('compareSelectedBtn');
  const syncChk=function(){
    const n=selectedMints.size;
    cmpBtn.textContent='Compare Selected ('+n+'/4)';
    cmpBtn.disabled=n<2||n>4;
  };
  vis.querySelectorAll('.pool-chk').forEach(function(cb){
    cb.onchange=function(){
      const m=cb.getAttribute('data-mint');
      if(cb.checked){if(selectedMints.size>=4){cb.checked=false;return}selectedMints.add(m)}else{selectedMints.delete(m)}
      syncChk();
    };
  });
  document.getElementById('pickTop3').onclick=function(){
    selectedMints.clear();
    vis.querySelectorAll('.pool-chk').forEach(function(cb,i){cb.checked=i<3;if(i<3)selectedMints.add(cb.getAttribute('data-mint'))});
    syncChk();
  };
  cmpBtn.onclick=function(){
    const arr=Array.from(selectedMints);
    if(arr.length>=2&&arr.length<=4){q.value=arr.join(',');run('/compare?q='+encodeURIComponent(arr.join(',')))}
  };
  vis.querySelectorAll('.row-analyze').forEach(function(b){
    b.onclick=function(){const m=b.getAttribute('data-mint');q.value=m;run('/analyze?q='+encodeURIComponent(m))};
  });
  vis.querySelectorAll('.row-gate').forEach(function(b){
    b.onclick=function(){const m=b.getAttribute('data-mint');q.value=m;run('/price-check?q='+encodeURIComponent(m)+'&amountUsd='+encodeURIComponent((document.getElementById('amtUsd')&&document.getElementById('amtUsd').value.trim())||'1000'))};
  });
}

function renderCompareView(j){
  const rec=j.recommendedPick||{},warn=j.highestRiskWarning||{};
  let h='';
  if(j.fallbackNotice)h+='<div class="card" style="border-color:#f5c542;color:#f5c542">'+esc(j.fallbackNotice)+'</div>';
  h+='<div class="grid2">';
  h+='<div class="card" style="border-color:'+(rec.safe?'rgba(46,229,157,.5)':'rgba(245,197,66,.5)')+';margin-bottom:0"><h3><span>Recommended Pick</span><span class="lvl lvl-'+esc(rec.level||'UNKNOWN')+'">'+(rec.safe?'SAFE LEADER':'CAUTION')+'</span></h3><div style="color:#dce7f3">'+esc(rec.summary||'')+'</div></div>';
  h+='<div class="card" style="border-color:rgba(255,77,109,.55);margin-bottom:0"><h3><span>Highest Risk Warning</span><span class="lvl lvl-CRITICAL">TRAP ALERT</span></h3><div style="color:#dce7f3">'+esc(warn.summary||'')+'</div></div>';
  h+='</div>';
  h+='<div class="card"><h2><span>Multi-Pool Side-by-Side Comparison Matrix ('+j.count+' tokens)</span><span class="badge attr">Data by CoinGecko API</span></h2>';
  h+='<div style="overflow-x:auto"><table><thead><tr><th>Rank</th><th>Token</th><th>Risk</th><th>Anomaly</th><th>Paper Liq</th><th>Paper/Real</th><th>Exit Status</th><th>Worst Slip</th><th>Max Safe Exit</th><th>Top Flags</th><th>Inspect</th></tr></thead><tbody>';
  (j.matrix||[]).forEach(function(r){
    const ratio=r.paperVsRealRatio!=null?Number(r.paperVsRealRatio):null;
    h+='<tr><td><b>#'+r.rank+'</b></td>';
    h+='<td><b>'+esc(r.name||r.mint.slice(0,8))+'</b><div style="font-size:11px;color:#88a0b8">'+esc(r.mint.slice(0,6)+'...'+r.mint.slice(-4))+'</div></td>';
    h+='<td><span class="lvl lvl-'+esc(r.level||'UNKNOWN')+'">'+esc(r.level||'UNKNOWN')+' ('+(r.riskScore!=null?r.riskScore:'n/a')+')</span></td>';
    h+='<td>'+(r.anomalyScore!=null?r.anomalyScore+'/100':'n/a')+'</td>';
    h+='<td>'+esc(fmtUsd(r.liquidityUsd))+'</td>';
    h+='<td style="color:'+(ratio&&ratio>=2?'#ff4d6d':'#2ee59d')+';font-weight:700">'+(ratio!=null?ratio.toFixed(2)+'x':'n/a')+'</td>';
    h+='<td>'+esc(r.exitStatus||'n/a')+'</td>';
    h+='<td style="color:'+(r.worstSlippagePct>15?'#ff4d6d':'#dce7f3')+'">'+(r.worstSlippagePct!=null?Number(r.worstSlippagePct).toFixed(1)+'%':'n/a')+'</td>';
    h+='<td style="color:'+(r.maxSafeExitUsd===0?'#ff4d6d':'#2ee59d')+';font-weight:700">'+esc(r.maxSafeExitUsd!=null?fmtUsd(r.maxSafeExitUsd):'n/a')+'</td>';
    h+='<td>'+esc((r.topFlags||[]).join(', ')||'none')+'</td>';
    h+='<td><button type="button" class="row-analyze" data-mint="'+esc(r.mint)+'">Deep Dive</button></td></tr>';
  });
  h+='</tbody></table></div></div>'+renderCitationsCard(j.citations)+renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
  vis.querySelectorAll('.row-analyze').forEach(function(b){
    b.onclick=function(){const m=b.getAttribute('data-mint');q.value=m;run('/analyze?q='+encodeURIComponent(m))};
  });
  vis.querySelectorAll('.row-gate').forEach(function(b){
    b.onclick=function(){const m=b.getAttribute('data-mint');q.value=m;run('/price-check?q='+encodeURIComponent(m)+'&amountUsd='+encodeURIComponent((document.getElementById('amtUsd')&&document.getElementById('amtUsd').value.trim())||'1000'))};
  });
}

function render402View(j,payHdr){
  const acc=(j.accepts&&j.accepts[0])||{};
  const rawJson=JSON.stringify(j,null,2);
  let h='<div class="card" style="border-color:rgba(78,168,222,.6)"><h2><span>HTTP 402 Payment Required — Solana USDC (x402 v2)</span><span class="badge btn-x402">x402Version: '+esc(j.x402Version||2)+'</span></h2>';
  h+='<div style="color:#b8d0e8;margin-bottom:10px">Unpaid requests to <code>/premium/analyze</code> receive a standard machine-payable x402 v2 Solana USDC challenge. Autonomous agents settle natively on Solana without API keys or subscriptions.</div>';
  h+='<div class="kpis">';
  h+='<div class="kpi"><div class="k">Network (CAIP-2)</div><div class="v" style="font-size:12px">'+esc(acc.network||'')+'</div></div>';
  h+='<div class="kpi"><div class="k">USDC Amount</div><div class="v" style="color:#2ee59d">$'+(Number(acc.amount||0)/1e6).toFixed(2)+' USDC</div></div>';
  h+='<div class="kpi"><div class="k">SPL Asset</div><div class="v" style="font-size:11.5px">'+esc((acc.asset||'').slice(0,8)+'...')+'</div></div>';
  h+='<div class="kpi"><div class="k">Recipient (payTo)</div><div class="v" style="font-size:11.5px">'+esc((acc.payTo||'').slice(0,8)+'...')+'</div></div>';
  h+='</div>';
  if(payHdr)h+='<div style="margin-top:10px;font-size:11.5px;color:#88a0b8">Header <code>PAYMENT-REQUIRED</code> (base64, '+payHdr.length+' chars) <button type="button" data-copy="'+esc(payHdr)+'" style="padding:2px 8px;font-size:11px;margin-left:6px">Copy Header</button></div>';
  h+='<div style="margin-top:10px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px"><span style="font-size:12px;color:#88a0b8">Decoded x402 v2 Challenge Payload</span><button type="button" data-copy="'+esc(rawJson)+'">Copy 402 JSON</button></div><div class="codebox">'+esc(rawJson)+'</div></div></div>'+renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
}

function renderPriceCheckView(j){
  const v=j.verdict||'BLOCK';
  const vClass=v==='SAFE'?'lvl-LOW':v==='WARN'?'lvl-MEDIUM':'lvl-CRITICAL';
  let h='';
  if(j.fallbackNotice)h+='<div class="card" style="border-color:#f5c542;color:#f5c542">'+esc(j.fallbackNotice)+'</div>';
  h+='<div class="card"><h2><span>Pre-Trade Swap Price-Check Gate — '+esc(j.name||j.mint)+' ($'+Number(j.amountUsd||0).toLocaleString('en-US')+')</span><span class="lvl '+vClass+'">'+esc(v)+'</span></h2>';
  h+='<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;font-size:12px;color:#88a0b8"><span>Mint: <code>'+esc(j.mint)+'</code></span><span class="badge attr">Data by CoinGecko API</span><button type="button" id="pcTrySolid" style="padding:3px 9px;font-size:11.5px">Compare: SOLID ($2,500 SAFE)</button><button type="button" id="pcTryWash" style="padding:3px 9px;font-size:11.5px">Compare: WASHY ($2,500 BLOCK)</button></div>';
  h+='<div class="kpis">';
  h+='<div class="kpi"><div class="k">CoinGecko Spot USD</div><div class="v">'+esc(j.coingeckoSpotUsd!=null?'$'+Number(j.coingeckoSpotUsd).toPrecision(5):'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Jupiter Exec USD</div><div class="v">'+esc(j.jupiterExecUsd!=null?'$'+Number(j.jupiterExecUsd).toPrecision(5):'no route')+'</div></div>';
  h+='<div class="kpi"><div class="k">Spot vs Quote Gap</div><div class="v" style="color:'+(j.gapBps==null||j.gapBps>500?'#ff4d6d':j.gapBps>150?'#f5c542':'#2ee59d')+'">'+(j.gapBps!=null?j.gapBps+' bps':'NO ROUTE')+'</div></div>';
  h+='<div class="kpi"><div class="k">Quoted USDC Out</div><div class="v">'+esc(fmtUsd(j.quotedOutUsd))+'</div></div>';
  h+='<div class="kpi"><div class="k">Jupiter Price Impact</div><div class="v">'+(j.priceImpactPct!=null?Number(j.priceImpactPct).toFixed(2)+'%':'n/a')+'</div></div>';
  h+='<div class="kpi"><div class="k">Honeypot / Risk</div><div class="v">'+esc((j.isHoneypot||'unknown').toUpperCase()+' · '+(j.level||'N/A'))+'</div></div>';
  h+='</div>';
  h+='<div style="margin-top:12px"><div style="font-size:11.5px;color:#88a0b8;margin-bottom:6px">GATE DECISION REASONS (SAFE &lt;= 150 bps · WARN 150-500 bps · BLOCK &gt; 500 bps / honeypot / CRITICAL)</div><div class="flags">';
  (j.reasons||[]).forEach(function(rsn){
    const sev=rsn.indexOf('BLOCK')===0?'high':rsn.indexOf('WARN')===0?'medium':'low';
    h+='<div class="flag"><span class="flag-sev sev-'+sev+'">'+esc(v)+'</span><span style="color:#dce7f3">'+esc(rsn)+'</span></div>';
  });
  h+='</div></div></div>';
  if(j.attestation&&j.attestation.instruction){
    const attJson=JSON.stringify(j.attestation.instruction,null,2);
    h+='<div class="card"><h3><span>Unsigned Solana Memo v2 Gate Attestation</span><button type="button" data-copy="'+esc(attJson)+'">Copy Memo v2 JSON</button></h3>';
    h+='<div style="font-size:12px;color:#88a0b8;margin-bottom:6px">Program: <code>'+esc(j.attestation.instruction.programId)+'</code> · SHA-256: <code>'+esc(j.attestation.decisionDigest)+'</code></div>';
    h+='<div class="codebox">'+esc(attJson)+'</div></div>';
  }
  h+=renderCitationsCard(j.citations);
  h+=renderMcpCard();
  vis.innerHTML=h;bindCopyButtons(vis);
  const bSolid=document.getElementById('pcTrySolid'),bWash=document.getElementById('pcTryWash');
  if(bSolid)bSolid.onclick=function(){demo.checked=true;q.value='${FIXTURE_MINTS.solid}';run('/price-check?q=${FIXTURE_MINTS.solid}&amountUsd=2500')};
  if(bWash)bWash.onclick=function(){demo.checked=true;q.value='${FIXTURE_MINTS.wash}';run('/price-check?q=${FIXTURE_MINTS.wash}&amountUsd=2500')};
}

async function runBlinkPreview(kind){
  const mode=kind==='price-check'?'price-check':'attest';
  const target=(q.value.trim()||'${FIXTURE_MINTS.wash}').split(',')[0].trim();
  q.value=target;
  const amt=(document.getElementById('amtUsd')&&document.getElementById('amtUsd').value.trim())||'2500';
  const baseAct=mode==='price-check'?'/api/actions/price-check?q='+encodeURIComponent(target)+'&amountUsd='+encodeURIComponent(amt):'/api/actions/attest?q='+encodeURIComponent(target);
  const actPath=withDemo(baseAct);
  statusPill.textContent='Fetching /actions.json + '+actPath+' ...';
  try{
    const rs=await Promise.all([fetch('/actions.json'),fetch(actPath)]);
    const rulesJson=await rs[0].json();
    const actJson=await rs[1].json();
    const fullActionUrl=location.origin+actPath;
    const dialUrl='https://dial.to/?action='+encodeURIComponent('solana-action:'+fullActionUrl);
    const hdrVer=rs[1].headers.get('X-Action-Version')||'2.1.3';
    const hdrChain=rs[1].headers.get('X-Blockchain-Ids')||'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
    out.textContent='GET /actions.json -> HTTP '+rs[0].status+'\\n'+JSON.stringify(rulesJson,null,2)+'\\n\\nGET '+actPath+' -> HTTP '+rs[1].status+'\\n'+JSON.stringify(actJson,null,2);
    statusPill.textContent='Actions v'+hdrVer+' Ready · Data by CoinGecko API';
    let h='<div class="card" style="border-color:rgba(46,229,157,.55)"><h2><span>Solana Actions &amp; Blinks v2 Inspector (Zero Server Private Keys)</span><span class="badge attr">Data by CoinGecko API</span></h2>';
    h+='<div class="row" style="margin-bottom:10px"><button type="button" id="blinkModeAttest" class="'+(mode==='attest'?'btn-cta':'')+'">Action 1: Risk Audit Proof (/api/actions/attest)</button><button type="button" id="blinkModeGate" class="'+(mode==='price-check'?'btn-warn':'')+'">Action 2: Swap-Gate Proof (/api/actions/price-check)</button></div>';
    h+='<div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;margin-bottom:12px"><img src="/icon.svg" alt="Sentinel Action Icon" width="76" height="76" style="border-radius:10px;border:1px solid #25384d;background:#080d14"><div style="flex:1;min-width:240px"><div style="font-size:15px;font-weight:700;color:#2ee59d;margin-bottom:4px">'+esc(actJson.title||'Solana Action')+'</div><div style="color:#dce7f3;font-size:12.5px;margin-bottom:8px">'+esc(actJson.description||actJson.message||'')+'</div><div style="display:flex;gap:8px;flex-wrap:wrap"><span class="badge badge-green">X-Action-Version: '+esc(hdrVer)+'</span><span class="badge">Chain: '+esc(hdrChain)+'</span></div></div></div>';
    h+='<div class="kpis" style="margin-bottom:12px"><div class="kpi"><div class="k">Root Discovery</div><div class="v" style="font-size:12px"><a href="/actions.json" target="_blank" rel="noopener noreferrer" style="color:#7cc6f5">/actions.json</a> ('+((rulesJson.rules||[]).length)+' rules)</div></div><div class="kpi"><div class="k">Action Endpoint</div><div class="v" style="font-size:11.5px"><code>'+esc(actPath)+'</code></div></div><div class="kpi"><div class="k">dial.to Blink Unfurl</div><div class="v" style="font-size:12px"><a href="'+esc(dialUrl)+'" target="_blank" rel="noopener noreferrer" style="color:#2ee59d">Open in dial.to</a></div><div style="font-size:10.5px;color:#f5c542;margin-top:3px">Unregistered dev domain may show Dialect notice; use the 1-Click Unsigned Tx Builder below.</div></div></div>';
    h+='<div style="margin-bottom:10px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px"><span style="font-size:12px;color:#88a0b8">Shareable Blink URL (dial.to)</span><button type="button" data-copy="'+esc(dialUrl)+'">Copy Blink URL</button></div><div class="codebox">'+esc(dialUrl)+'</div></div>';
    h+='<div style="background:#090e15;border:1px solid #1e2f42;border-radius:6px;padding:10px;margin-bottom:10px"><div style="font-size:12px;color:#f5c542;font-weight:700;margin-bottom:6px">1-CLICK UNSIGNED SOLANA LEGACY TX BUILDER (POST '+esc(actPath)+')</div>';
    h+='<div class="row" style="margin-bottom:6px"><input id="blinkAcct" type="text" value="BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3" placeholder="Fee-payer Base58 Solana public key (32 bytes)"><button id="btnBuildUnsignedTx" class="btn-cta" type="button">Build Unsigned Memo v2 Tx</button></div>';
    h+='<div id="blinkTxOut" style="font-size:12px;color:#88a0b8">Click <b>Build Unsigned Memo v2 Tx</b> to POST <code>{ account }</code> and inspect the serialized Base64 Solana Legacy Transaction.</div></div>';
    h+='<div><div style="font-size:12px;color:#88a0b8;margin-bottom:4px">GET /actions.json + ActionGetResponse Payload</div><div class="codebox">'+esc(JSON.stringify({actionsJson:rulesJson,actionGet:actJson},null,2))+'</div></div></div>'+renderMcpCard();
    vis.innerHTML=h;bindCopyButtons(vis);
    const bAtt=document.getElementById('blinkModeAttest'),bGate=document.getElementById('blinkModeGate');
    if(bAtt)bAtt.onclick=function(){runBlinkPreview('attest')};
    if(bGate)bGate.onclick=function(){runBlinkPreview('price-check')};
    const txBtn=document.getElementById('btnBuildUnsignedTx'),txBox=document.getElementById('blinkTxOut'),acctIn=document.getElementById('blinkAcct');
    if(txBtn)txBtn.onclick=async function(){
      txBox.textContent='Serializing unsigned Solana Legacy Memo v2 transaction...';
      try{
        const pr=await fetch(actPath,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:acctIn.value.trim()})});
        const pj=await pr.json();
        out.textContent+='\\n\\nPOST '+actPath+' -> HTTP '+pr.status+'\\n'+JSON.stringify(pj,null,2);
        if(pr.status!==200){txBox.innerHTML='<span style="color:#ff4d6d">HTTP '+pr.status+': '+esc(pj.message||JSON.stringify(pj))+'</span>';return}
        const rawLen=pj.transaction?atob(pj.transaction).length:0;
        txBox.innerHTML='<div style="color:#2ee59d;font-weight:700;margin-bottom:4px">HTTP 200 · Unsigned Legacy Tx Serialized ('+rawLen+' bytes · 0 private keys · 1 empty 64B sig slot)</div><div style="margin-bottom:4px;color:#dce7f3">'+esc(pj.message||'')+'</div><div class="codebox">'+esc(pj.transaction||'')+'</div>';
      }catch(err){
        txBox.innerHTML='<span style="color:#ff4d6d">Tx build error: '+esc(err&&err.message?err.message:String(err))+'</span>';
      }
    };
  }catch(e){
    statusPill.textContent='Blink preview error';
    vis.innerHTML='<div class="card" style="border-color:#ff4d6d"><h3>Action Error</h3><div>'+esc(e.message)+'</div></div>';
  }
}

function renderPicks(rs){
  const box=document.getElementById('picks');box.textContent='';
  rs.slice(0,6).forEach(function(x){
    const b=document.createElement('button');b.type='button';b.className='pick';
    b.textContent=x.name+' ['+x.riskScore+']';
    b.onclick=function(){q.value=x.mint;run('/analyze?q='+encodeURIComponent(x.mint))};
    box.appendChild(b);
  });
}

async function run(path,headers){
  const u=withDemo(path);
  statusPill.textContent='Fetching '+u+' ...';
  out.textContent='Running '+u+' ...';
  try{
    const r=await fetch(u,{headers:headers||{}});
    const t=await r.text();
    let j;try{j=JSON.parse(t)}catch(e){}
    const s=j&&typeof j.markdown==='string'?j.markdown+'\\n\\n--- JSON ---\\n'+JSON.stringify(Object.assign({},j,{markdown:undefined}),null,2):(j?JSON.stringify(j,null,2):t);
    out.textContent='HTTP '+r.status+'\\n'+s;
    statusPill.textContent='HTTP '+r.status+' · '+u+' · Data by CoinGecko API';
    if(r.status===402&&j){render402View(j,r.headers.get('PAYMENT-REQUIRED')||'')}
    else if(j&&Array.isArray(j.results)){renderPicks(j.results);renderScanView(j)}
    else if(j&&Array.isArray(j.matrix)){renderCompareView(j)}
    else if(j&&j.coingeckoSpotUsd!==undefined&&j.gapBps!==undefined&&Array.isArray(j.reasons)){renderPriceCheckView(j)}
    else if(j&&j.whyItMoved&&!j.exitLiquidity&&!j.mode){renderWhyMovedOnlyView(j)}
    else if(j&&j.mint){renderAnalyzeView(j)}
    else{vis.innerHTML='<div class="card"><h3>HTTP '+r.status+'</h3><div class="codebox">'+esc(s)+'</div></div>'+renderMcpCard();bindCopyButtons(vis)}
  }catch(e){
    statusPill.textContent='Request error';
    out.textContent='Error: '+e.message;
    vis.innerHTML='<div class="card" style="border-color:#ff4d6d"><h3>Request Error</h3><div>'+esc(e.message)+'</div></div>';
  }
}

const scanModeEl=document.getElementById('scanMode'),amtEl=document.getElementById('amtUsd');
document.getElementById('fillRug').onclick=function(){q.value='${FIXTURE_MINTS.rug}';demo.checked=true;run('/analyze?q=${FIXTURE_MINTS.rug}')};
document.getElementById('fillWash').onclick=function(){q.value='${FIXTURE_MINTS.wash}';demo.checked=true;run('/analyze?q=${FIXTURE_MINTS.wash}')};
document.getElementById('fillOk').onclick=function(){q.value='${FIXTURE_MINTS.solid}';demo.checked=true;run('/analyze?q=${FIXTURE_MINTS.solid}')};
document.getElementById('btnMegaScan').onclick=function(){demo.checked=false;scanModeEl.value='megafilter';run('/scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000&limit=10')};
document.getElementById('btnLiveScan').onclick=function(){demo.checked=false;scanModeEl.value='all';run('/scan?limit=10')};
document.getElementById('liveBonk').onclick=function(){demo.checked=false;q.value='BONK';run('/analyze?q=BONK')};
document.getElementById('liveJup').onclick=function(){demo.checked=false;q.value='JUP';run('/analyze?q=JUP')};
document.getElementById('liveSol').onclick=function(){demo.checked=false;q.value='SOL';run('/analyze?q=SOL')};
document.getElementById('btnWhyMoved').onclick=function(){demo.checked=true;q.value='${FIXTURE_MINTS.wash}';run('/why-moved?q=${FIXTURE_MINTS.wash}')};
document.getElementById('btnPriceCheckDemo').onclick=function(){demo.checked=true;q.value='${FIXTURE_MINTS.wash}';amtEl.value='2500';run('/price-check?q=${FIXTURE_MINTS.wash}&amountUsd=2500')};
document.getElementById('btnBlinkPreview').onclick=function(){if(!q.value.trim()){demo.checked=true;q.value='${FIXTURE_MINTS.wash}'}runBlinkPreview()};
document.getElementById('btnDemoCompare').onclick=function(){demo.checked=true;const qs='${FIXTURE_MINTS.solid},${FIXTURE_MINTS.wash},${FIXTURE_MINTS.rug}';q.value=qs;run('/compare?q='+encodeURIComponent(qs))};
document.getElementById('btnInspect402').onclick=function(){demo.checked=true;dev.checked=false;q.value='${FIXTURE_MINTS.rug}';run('/premium/analyze?q=${FIXTURE_MINTS.rug}')};
document.getElementById('scan').onclick=function(){const m=scanModeEl.value||'all';run('/scan?mode='+encodeURIComponent(m)+(m==='megafilter'?'&minReserveUsd=10000&minVolume24hUsd=5000':'')+'&limit=10')};
document.getElementById('analyze').onclick=function(){run('/analyze?q='+encodeURIComponent(q.value.trim()))};
document.getElementById('whyMovedBtn').onclick=function(){run('/why-moved?q='+encodeURIComponent(q.value.trim()))};
document.getElementById('priceCheckBtn').onclick=function(){run('/price-check?q='+encodeURIComponent(q.value.trim())+'&amountUsd='+encodeURIComponent(amtEl.value.trim()||'1000'))};
document.getElementById('compareBtn').onclick=function(){run('/compare?q='+encodeURIComponent(q.value.trim()))};
document.getElementById('blinkBtn').onclick=function(){runBlinkPreview()};
document.getElementById('premium').onclick=function(){run('/premium/analyze?q='+encodeURIComponent(q.value.trim()),dev.checked?{'x-payment':'dev-paid'}:{})};
</script></body></html>`;

function json(code: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json", ...CORS, ...extraHeaders } });
}

function actionsJson(code: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json", ...ACTIONS_CORS, ...extraHeaders },
  });
}

function parseOptionalNonNegNumber(raw: unknown, fieldName: string): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${fieldName} must be a non-negative number` };
  return { ok: true, value: Math.min(1_000_000_000, n) };
}

const ACTION_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0b1929"/><stop offset="100%" stop-color="#070b10"/></linearGradient></defs><rect width="400" height="400" rx="44" fill="url(#g)" stroke="#2ee59d" stroke-width="6"/><circle cx="200" cy="148" r="72" fill="#102336" stroke="#2ee59d" stroke-width="4"/><path d="M154 176l28-36 22 18 42-52" fill="none" stroke="#2ee59d" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><circle cx="246" cy="106" r="7" fill="#f5c542"/><text x="200" y="268" fill="#dce7f3" font-family="monospace" font-size="24" font-weight="bold" text-anchor="middle">LONG-TAIL SENTINEL</text><text x="200" y="302" fill="#2ee59d" font-family="monospace" font-size="17" text-anchor="middle">Solana Memo v2 Proof</text><rect x="74" y="328" width="252" height="34" rx="17" fill="#1b2217" stroke="#f5c542" stroke-width="2"/><text x="200" y="350" fill="#f5c542" font-family="monospace" font-size="14" font-weight="bold" text-anchor="middle">Data by CoinGecko API</text></svg>`;

export async function handleWeb(req: Request, o: ServerOpts): Promise<Response> {
  const u = new URL(req.url);
  const actionRoute = isActionPath(u.pathname);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: actionRoute ? ACTIONS_CORS : CORS });
  }
  const isDemo = u.searchParams.get("demo") === "1";
  const sentinel = isDemo && o.demoSentinel ? o.demoSentinel : o.sentinel;
  try {
    if (req.method === "GET" && u.pathname === "/") {
      return new Response(PAGE, { status: 200, headers: { "content-type": "text/html; charset=utf-8", ...CORS } });
    }
    if (req.method === "GET" && u.pathname === "/favicon.ico") {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0b0f14"/><path d="M8 22l5-6 4 3 7-9" fill="none" stroke="#3ddc97" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      return new Response(svg, { status: 200, headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", ...CORS } });
    }
    if (u.pathname === "/icon.svg") {
      if (req.method !== "GET") {
        return actionsJson(405, { message: "Method not allowed" }, { allow: "GET, OPTIONS" });
      }
      return new Response(ACTION_ICON_SVG, {
        status: 200,
        headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", ...ACTIONS_CORS },
      });
    }
    if (u.pathname === "/actions.json") {
      if (req.method !== "GET") {
        return actionsJson(405, { message: "Method not allowed" }, { allow: "GET, OPTIONS" });
      }
      return actionsJson(200, {
        rules: [
          { pathPattern: "/api/actions/**", apiPath: "/api/actions/**" },
          { pathPattern: "/attest/**", apiPath: "/api/actions/attest/**" },
        ],
      });
    }
    if (
      u.pathname === "/api/actions/attest"
      || u.pathname.startsWith("/api/actions/attest/")
      || u.pathname === "/attest"
      || u.pathname.startsWith("/attest/")
    ) {
      let pathTail = "";
      try {
        pathTail = u.pathname.startsWith("/api/actions/attest/")
          ? decodeURIComponent(u.pathname.slice("/api/actions/attest/".length))
          : u.pathname.startsWith("/attest/")
            ? decodeURIComponent(u.pathname.slice("/attest/".length))
            : "";
      } catch {
        return actionsJson(400, { message: "Invalid URL encoding in target path" });
      }
      const normalizeActionTarget = (v: unknown): string | undefined => {
        if (typeof v !== "string") return undefined;
        const trimmed = v.trim();
        return !trimmed || trimmed === "{target}" ? undefined : trimmed;
      };
      const demoSuffix = isDemo ? "&demo=1" : "";

      if (req.method === "GET") {
        const rawQ = normalizeActionTarget(u.searchParams.get("q")) ?? normalizeActionTarget(pathTail);
        if (!rawQ) {
          return actionsJson(200, {
            type: "action",
            icon: `${u.origin}/icon.svg`,
            title: `Solana Long-Tail Sentinel v${VERSION} — Memo v2 Audit Proof`,
            description: `Run an 8-endpoint CoinGecko Pro + 3-tier Jupiter USDC exit-liquidity audit on any Solana token and anchor the SHA-256 risk verdict on-chain via Solana Memo v2 (zero server private keys). ${ATTRIBUTION}.`,
            label: "Anchor Memo v2 Proof",
            links: {
              actions: [
                {
                  type: "transaction",
                  label: "Anchor Memo v2 Proof",
                  href: `${u.origin}/api/actions/attest?q={target}${demoSuffix}`,
                  parameters: [
                    {
                      name: "target",
                      label: "Solana SPL mint address or token symbol",
                      required: true,
                      type: "text",
                    },
                  ],
                },
              ],
            },
          });
        }
        const qCheck = validateTarget(rawQ);
        if (!qCheck.ok) return actionsJson(400, { message: qCheck.error });
        const d = await sentinel.analyze(qCheck.value, "free");
        const citCount = d.citations?.length ?? 0;
        const riskSummary = d.risk ? `${d.risk.level} (${d.risk.score}/100, anomaly ${d.risk.anomalyScore}/100)` : "UNKNOWN";
        const safeExit = d.exitLiquidity?.maxSafeExitUsd != null
          ? `$${d.exitLiquidity.maxSafeExitUsd.toLocaleString("en-US")}`
          : "n/a";
        return actionsJson(200, {
          type: "action",
          icon: `${u.origin}/icon.svg`,
          title: `Sentinel Audit: ${d.pool?.name ?? d.mint.slice(0, 12)} [${d.risk?.level ?? "UNKNOWN"}]`,
          description: `Risk: ${riskSummary} · Max safe USDC exit: ${safeExit} · ${citCount} grounded citations · Verdict: ${d.verdict} · SHA-256: ${(d.attestation?.decisionDigest ?? "").slice(0, 16)}... (${ATTRIBUTION})`,
          label: "Anchor Memo v2 Proof",
          links: {
            actions: [
              {
                type: "transaction",
                label: "Anchor Memo v2 Proof",
                href: `${u.origin}/api/actions/attest?q=${encodeURIComponent(d.mint)}${demoSuffix}`,
              },
              {
                type: "transaction",
                label: "Audit & Anchor Custom Token",
                href: `${u.origin}/api/actions/attest?q={target}${demoSuffix}`,
                parameters: [
                  {
                    name: "target",
                    label: "Enter Solana SPL mint address or token symbol",
                    required: true,
                    type: "text",
                  },
                ],
              },
              {
                type: "transaction",
                label: "Anchor $2,500 Swap-Gate Proof",
                href: `${u.origin}/api/actions/price-check?q=${encodeURIComponent(d.mint)}&amountUsd=2500${demoSuffix}`,
              },
            ],
          },
        });
      }

      if (req.method === "POST") {
        const bodyRead = await readBodyWithLimit(req);
        if (!bodyRead.ok) {
          return actionsJson(413, { message: "Action POST body exceeds 64KB limit" });
        }
        let body: Record<string, unknown>;
        try {
          const parsed = JSON.parse(bodyRead.text);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return actionsJson(400, { message: "Invalid Action POST JSON payload" });
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return actionsJson(400, { message: "Malformed JSON body in Action POST request" });
        }

        const account = typeof body.account === "string" ? body.account.trim() : "";
        if (!account) {
          return actionsJson(400, { message: "Missing required Solana wallet 'account' public key" });
        }
        let payerBytes: Uint8Array;
        try {
          payerBytes = decodeSolanaPubkey(account);
        } catch (err) {
          return actionsJson(400, {
            message: err instanceof Error ? err.message : "Invalid Solana Base58 32-byte public key",
          });
        }
        if (bytesEqual(payerBytes, decodeSolanaPubkey(MEMO_PROGRAM_ID))) {
          return actionsJson(400, { message: "account feePayer cannot be the Memo v2 program address" });
        }

        const dataObj = body.data && typeof body.data === "object" && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : {};
        const rawQ =
          normalizeActionTarget(u.searchParams.get("q"))
          ?? normalizeActionTarget(pathTail)
          ?? normalizeActionTarget(dataObj.target)
          ?? "";
        if (!rawQ) {
          return actionsJson(400, { message: "Target Solana token query (q) is required" });
        }
        const qCheck = validateTarget(rawQ);
        if (!qCheck.ok) return actionsJson(400, { message: qCheck.error });

        const [d, bh] = await Promise.all([
          sentinel.analyze(qCheck.value, "free"),
          sentinel.getLatestBlockhash(),
        ]);
        const att = d.attestation!;
        const transaction = buildUnsignedMemoTransaction({
          feePayer: account,
          recentBlockhash: bh.blockhash,
          memoUtf8: att.instruction.dataUtf8,
        });
        return actionsJson(200, {
          type: "transaction",
          transaction,
          message: `Unsigned Solana Memo v2 proof ready for ${d.pool?.name ?? d.mint} [${d.risk?.level ?? "UNKNOWN"} ${d.risk?.score ?? "n/a"}/100, ${d.citations?.length ?? 0} citations, sha256 ${att.decisionDigest.slice(0, 16)}...]. (${ATTRIBUTION})`,
          attestation: {
            mint: d.mint,
            level: d.risk?.level ?? null,
            riskScore: d.risk?.score ?? null,
            citationsCount: d.citations?.length ?? 0,
            decisionDigest: att.decisionDigest,
            memoUtf8: att.instruction.dataUtf8,
            programId: att.instruction.programId,
            recentBlockhash: bh.blockhash,
            lastValidBlockHeight: bh.lastValidBlockHeight,
          },
        });
      }

      return actionsJson(405, { message: "Method not allowed" }, { allow: "GET, POST, OPTIONS" });
    }
    if (
      u.pathname === "/api/actions/price-check"
      || u.pathname.startsWith("/api/actions/price-check/")
    ) {
      let pathTail = "";
      try {
        pathTail = u.pathname.startsWith("/api/actions/price-check/")
          ? decodeURIComponent(u.pathname.slice("/api/actions/price-check/".length))
          : "";
      } catch {
        return actionsJson(400, { message: "Invalid URL encoding in target path" });
      }
      const normalizeActionParam = (v: unknown, placeholder: string): string | undefined => {
        if (typeof v === "number" && Number.isFinite(v)) return String(v);
        if (typeof v !== "string") return undefined;
        const trimmed = v.trim();
        return !trimmed || trimmed === placeholder ? undefined : trimmed;
      };
      const demoSuffix = isDemo ? "&demo=1" : "";

      if (req.method === "GET") {
        const rawQ = normalizeActionParam(u.searchParams.get("q"), "{target}") ?? normalizeActionParam(pathTail, "{target}");
        if (!rawQ) {
          return actionsJson(200, {
            type: "action",
            icon: `${u.origin}/icon.svg`,
            title: `Solana Long-Tail Sentinel v${VERSION} — Pre-Trade Swap Price-Check Gate`,
            description: `Compare CoinGecko Onchain spot USD against a live read-only Jupiter USDC swap quote (SAFE <= 150 bps / WARN 150-500 bps / BLOCK > 500 bps or honeypot) and anchor the SHA-256 gate verdict on-chain via Solana Memo v2. ${ATTRIBUTION}.`,
            label: "Gate Swap & Anchor Proof",
            links: {
              actions: [
                {
                  type: "transaction",
                  label: "Gate Swap & Anchor Proof",
                  href: `${u.origin}/api/actions/price-check?q={target}&amountUsd={amountUsd}${demoSuffix}`,
                  parameters: [
                    {
                      name: "target",
                      label: "Solana SPL mint address or token symbol",
                      required: true,
                      type: "text",
                    },
                    {
                      name: "amountUsd",
                      label: "Swap notional in USD (50..100000, e.g. 2500)",
                      required: false,
                      type: "number",
                    },
                  ],
                },
              ],
            },
          });
        }
        const qCheck = validateTarget(rawQ);
        if (!qCheck.ok) return actionsJson(400, { message: qCheck.error });
        const rawAmt = normalizeActionParam(u.searchParams.get("amountUsd"), "{amountUsd}");
        let amountUsd = 2500;
        if (rawAmt !== undefined) {
          const n = Number(rawAmt);
          if (!Number.isFinite(n) || n <= 0) {
            return actionsJson(400, { message: "amountUsd must be a positive number" });
          }
          amountUsd = clampPriceCheckAmount(n);
        }
        const report = await sentinel.checkSwapPrice(qCheck.value, amountUsd);
        const gapStr = report.gapBps !== null ? `${report.gapBps} bps` : "NO ROUTE";
        return actionsJson(200, {
          type: "action",
          icon: `${u.origin}/icon.svg`,
          title: `Swap Gate ($${report.amountUsd.toLocaleString("en-US")}): ${report.name ?? report.mint.slice(0, 12)} [${report.verdict}]`,
          description: `Verdict: ${report.verdict} · Spot-vs-Jupiter Gap: ${gapStr} · Structural Risk: ${report.level ?? "UNKNOWN"} (${report.riskScore ?? "n/a"}/100) · ${report.citations.length} grounded citations · SHA-256: ${report.attestation.decisionDigest.slice(0, 16)}... (${ATTRIBUTION})`,
          label: `Anchor ${report.verdict} Gate Proof`,
          links: {
            actions: [
              {
                type: "transaction",
                label: `Anchor $${report.amountUsd.toLocaleString("en-US")} ${report.verdict} Proof`,
                href: `${u.origin}/api/actions/price-check?q=${encodeURIComponent(report.mint)}&amountUsd=${report.amountUsd}${demoSuffix}`,
              },
              {
                type: "transaction",
                label: "Check Custom Swap Size (USD)",
                href: `${u.origin}/api/actions/price-check?q=${encodeURIComponent(report.mint)}&amountUsd={amountUsd}${demoSuffix}`,
                parameters: [
                  {
                    name: "amountUsd",
                    label: "Enter USD trade size (50..100000)",
                    required: true,
                    type: "number",
                  },
                ],
              },
            ],
          },
        });
      }

      if (req.method === "POST") {
        const bodyRead = await readBodyWithLimit(req);
        if (!bodyRead.ok) {
          return actionsJson(413, { message: "Action POST body exceeds 64KB limit" });
        }
        let body: Record<string, unknown>;
        try {
          const parsed = JSON.parse(bodyRead.text);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return actionsJson(400, { message: "Invalid Action POST JSON payload" });
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return actionsJson(400, { message: "Malformed JSON body in Action POST request" });
        }

        const account = typeof body.account === "string" ? body.account.trim() : "";
        if (!account) {
          return actionsJson(400, { message: "Missing required Solana wallet 'account' public key" });
        }
        let payerBytes: Uint8Array;
        try {
          payerBytes = decodeSolanaPubkey(account);
        } catch (err) {
          return actionsJson(400, {
            message: err instanceof Error ? err.message : "Invalid Solana Base58 32-byte public key",
          });
        }
        if (bytesEqual(payerBytes, decodeSolanaPubkey(MEMO_PROGRAM_ID))) {
          return actionsJson(400, { message: "account feePayer cannot be the Memo v2 program address" });
        }

        const dataObj = body.data && typeof body.data === "object" && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : {};
        const rawQ =
          normalizeActionParam(u.searchParams.get("q"), "{target}")
          ?? normalizeActionParam(pathTail, "{target}")
          ?? normalizeActionParam(dataObj.target, "{target}")
          ?? "";
        if (!rawQ) {
          return actionsJson(400, { message: "Target Solana token query (q) is required" });
        }
        const qCheck = validateTarget(rawQ);
        if (!qCheck.ok) return actionsJson(400, { message: qCheck.error });

        const rawAmt =
          normalizeActionParam(u.searchParams.get("amountUsd"), "{amountUsd}")
          ?? normalizeActionParam(dataObj.amountUsd, "{amountUsd}");
        let amountUsd: number | undefined;
        if (rawAmt !== undefined) {
          const n = Number(rawAmt);
          if (!Number.isFinite(n) || n <= 0) {
            return actionsJson(400, { message: "amountUsd must be a positive number" });
          }
          amountUsd = clampPriceCheckAmount(n);
        }

        const [report, bh] = await Promise.all([
          sentinel.checkSwapPrice(qCheck.value, amountUsd),
          sentinel.getLatestBlockhash(),
        ]);
        const att = report.attestation;
        const transaction = buildUnsignedMemoTransaction({
          feePayer: account,
          recentBlockhash: bh.blockhash,
          memoUtf8: att.instruction.dataUtf8,
        });
        return actionsJson(200, {
          type: "transaction",
          transaction,
          message: `Unsigned Solana Memo v2 swap-gate proof ready for ${report.name ?? report.mint} [$${report.amountUsd.toLocaleString("en-US")} -> ${report.verdict}, gap ${report.gapBps !== null ? report.gapBps + " bps" : "no route"}, ${report.citations.length} citations, sha256 ${att.decisionDigest.slice(0, 16)}...]. (${ATTRIBUTION})`,
          priceCheck: {
            mint: report.mint,
            verdict: report.verdict,
            amountUsd: report.amountUsd,
            coingeckoSpotUsd: report.coingeckoSpotUsd,
            jupiterExecUsd: report.jupiterExecUsd,
            gapBps: report.gapBps,
            citationsCount: report.citations.length,
            decisionDigest: att.decisionDigest,
            memoUtf8: att.instruction.dataUtf8,
            programId: att.instruction.programId,
            recentBlockhash: bh.blockhash,
            lastValidBlockHeight: bh.lastValidBlockHeight,
          },
        });
      }

      return actionsJson(405, { message: "Method not allowed" }, { allow: "GET, POST, OPTIONS" });
    }
    const effPriceUsdc = normalizePriceUsdc(o.x402.priceUsdc);
    const effPayTo = (o.x402.payTo ?? "").trim();
    if (req.method === "GET" && u.pathname === "/llms.txt") {
      return new Response(buildLlmsTxt(u.origin, effPayTo, effPriceUsdc), {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", ...CORS },
      });
    }
    if (req.method === "GET" && u.pathname === "/openapi.json") {
      const q = (name: string, d: string) => ({ name, in: "query", required: false, description: d, schema: { type: "string" } });
      const ok = { "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { attribution: { type: "string" } } } } } } };
      return json(200, {
        openapi: "3.1.0",
        info: {
          title: "CoinGecko Long-Tail Sentinel",
          version: VERSION,
          description: `${ATTRIBUTION} — Autonomous Solana due-diligence, CoinGecko Analyst Pro Megafilter, Pre-Trade Swap Price-Check Gate, Solana Actions/Blinks v2 & Solana USDC x402 v2 server.`,
          "x-guidance":
            "Use GET /scan?mode=megafilter, GET /analyze?q=<mint>, GET /why-moved?q=<mint>, GET /price-check?q=<mint>&amountUsd=1000, or GET /compare?q=<m1>,<m2> for free cited Solana analytics (Data by CoinGecko API); GET/POST /api/actions/attest?q=<mint> & GET/POST /api/actions/price-check?q=<mint>&amountUsd=2500 for unsigned Solana Actions/Blinks v2 Memo v2 transactions; GET /premium/analyze?q=<mint> ($0.02 Solana USDC via x402 v2) for full dossiers; or connect MCP clients to POST /mcp.",
          contact: { email: "xgbtxy@users.noreply.github.com" },
        },
        servers: [{ url: u.origin }],
        paths: {
          "/scan": { get: { summary: "Scan Solana pools via CoinGecko Analyst Pro megafilter or new/trending feeds and score risk", security: [], parameters: [q("mode", "all | new | trending | megafilter"), q("minReserveUsd", "minimum USD reserve"), q("minVolume24hUsd", "minimum 24h USD volume"), q("sort", "megafilter sort order"), q("limit", "max results"), q("demo", "1 = offline fixtures")], responses: ok } },
          "/analyze": { get: { summary: "Analyze a Solana token mint or query with CoinGecko GT Trust Score, OHLCV catalysts, swap forensics, 3-tier Jupiter exit simulation, and citations", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")], responses: ok } },
          "/why-moved": { get: { summary: "Cited 'Why Did It Move?' attribution using CoinGecko hourly OHLCV candles, volume surge multiples, and wallet-level swap forensics", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")], responses: ok } },
          "/price-check": { get: { summary: "Pre-trade swap price-check gate comparing CoinGecko spot USD vs live Jupiter USDC quote (SAFE/WARN/BLOCK)", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("amountUsd", "Swap notional USD (50..100000, default 1000)"), q("demo", "1 = offline fixtures")], responses: ok } },
          "/actions.json": { get: { summary: "Solana Actions / Blinks v2 domain routing manifest", security: [], responses: ok } },
          "/api/actions/attest": {
            get: { summary: "Solana Actions v2 metadata card for anchoring Memo v2 risk proof", security: [], parameters: [q("q", "Solana token mint or query"), q("demo", "1 = offline fixtures")], responses: ok },
            post: { summary: "Build unsigned serialized Base64 Solana Legacy Transaction with Memo v2 SHA-256 attestation", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")], requestBody: { content: { "application/json": { schema: { type: "object", properties: { account: { type: "string" } }, required: ["account"] } } } }, responses: ok },
          },
          "/api/actions/price-check": {
            get: { summary: "Solana Actions v2 metadata card for Pre-Trade Swap Price-Check Gate Memo v2 proof", security: [], parameters: [q("q", "Solana token mint or query"), q("amountUsd", "Swap notional USD (50..100000)"), q("demo", "1 = offline fixtures")], responses: ok },
            post: { summary: "Build unsigned serialized Base64 Solana Legacy Transaction anchoring Pre-Trade Swap Gate verdict (SAFE/WARN/BLOCK)", security: [], parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("amountUsd", "Swap notional USD (50..100000)"), q("demo", "1 = offline fixtures")], requestBody: { content: { "application/json": { schema: { type: "object", properties: { account: { type: "string" } }, required: ["account"] } } } }, responses: ok },
          },
          "/compare": {
            get: {
              summary: "Compare 2-5 Solana tokens side-by-side by structural safety and real Jupiter USDC exit liquidity",
              security: [],
              parameters: [
                { ...q("q", "Comma-separated Solana token mints or search queries (2-5 items)"), required: true },
                q("demo", "1 = offline fixtures"),
              ],
              responses: {
                "200": {
                  description: "Side-by-side comparison matrix ranked by safety and real exit liquidity",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          attribution: { type: "string" },
                          generatedAt: { type: "string" },
                          count: { type: "integer" },
                          matrix: {
                            type: "array",
                            items: {
                              type: "object",
                              properties: {
                                rank: { type: "integer" },
                                mint: { type: "string" },
                                name: { type: ["string", "null"] },
                                riskScore: { type: ["number", "null"] },
                                level: { type: ["string", "null"] },
                                anomalyScore: { type: ["number", "null"] },
                                liquidityUsd: { type: ["number", "null"] },
                                exitStatus: { type: ["string", "null"] },
                                worstSlippagePct: { type: ["number", "null"] },
                                maxSafeExitUsd: { type: ["number", "null"] },
                                paperVsRealRatio: { type: ["number", "null"] },
                                topFlags: { type: "array", items: { type: "string" } },
                              },
                            },
                          },
                          recommendedPick: { type: "object" },
                          highestRiskWarning: { type: "object" },
                          markdown: { type: "string" },
                        },
                        required: ["attribution", "count", "matrix", "recommendedPick", "highestRiskWarning"],
                      },
                    },
                  },
                },
                "400": { description: "Invalid query parameter q (must provide 2-5 targets)" },
              },
            },
          },
          "/premium/analyze": {
            get: {
              summary: "Premium analysis, paid via x402 v2 (USDC on Solana)",
              "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: effPriceUsdc.toFixed(6) }, protocols: [{ x402: {} }] },
              parameters: [{ ...q("q", "Solana token mint or query"), required: true }, q("demo", "1 = offline fixtures")],
              responses: {
                "200": {
                  description: "Full due-diligence dossier with 3-tier exit-liquidity simulation and Memo v2 attestation",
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
          "/mcp": { post: { summary: "Streamable HTTP MCP JSON-RPC 2.0 endpoint (initialize, notifications/initialized, ping, tools/list, tools/call, resources/list, prompts/list)", security: [], requestBody: { content: { "application/json": { schema: { type: "object" } } } }, responses: ok } },
        },
        "x-attribution": ATTRIBUTION,
      });
    }
    if (u.pathname === "/health") return json(200, { ok: true, version: VERSION, attribution: ATTRIBUTION });
    if (u.pathname === "/.well-known/x402") {
      return json(200, {
        x402Version: 2,
        service: "coingecko-longtail-agent",
        version: VERSION,
        attribution: ATTRIBUTION,
        network: SOLANA_MAINNET,
        asset: SOLANA_USDC_MINT,
        payTo: effPayTo || null,
        priceUsdc: String(effPriceUsdc),
        mcpEndpoint: "/mcp",
        mcpUrl: `${u.origin}/mcp`,
        facilitator: (o.x402.facilitatorUrl || "https://x402.org/facilitator").trim().replace(/\/$/, ""),
        resources: [`${u.origin}/premium/analyze`],
        endpoints: {
          freeScan: "/scan",
          megafilterScan: "/scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000",
          freeAnalyze: "/analyze?q=<mint>",
          freeWhyMoved: "/why-moved?q=<mint>",
          freePriceCheck: "/price-check?q=<mint>&amountUsd=1000",
          freeCompare: "/compare?q=<mint1>,<mint2>",
          solanaActionsManifest: "/actions.json",
          solanaActionAttest: "/api/actions/attest?q=<mint>",
          solanaActionPriceCheck: "/api/actions/price-check?q=<mint>&amountUsd=2500",
          premiumDossier: "/premium/analyze?q=<mint>",
          mcp: "/mcp",
          openapi: "/openapi.json",
          llmsTxt: "/llms.txt",
        },
      });
    }
    const methodNotAllowed = (allow: string) =>
      new Response(JSON.stringify({ error: "method not allowed", attribution: ATTRIBUTION }), {
        status: 405,
        headers: { "content-type": "application/json", allow, ...CORS },
      });
    if (u.pathname === "/analyze") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const qCheck = validateTarget(u.searchParams.get("q"));
      if (!qCheck.ok) return json(400, { error: qCheck.error, attribution: ATTRIBUTION });
      const d = await sentinel.analyze(qCheck.value, "free");
      return json(200, freeView(d));
    }
    if (u.pathname === "/why-moved") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const qCheck = validateTarget(u.searchParams.get("q"));
      if (!qCheck.ok) return json(400, { error: qCheck.error, attribution: ATTRIBUTION });
      return json(200, await sentinel.explainMove(qCheck.value));
    }
    if (u.pathname === "/price-check") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const qCheck = validateTarget(u.searchParams.get("q"));
      if (!qCheck.ok) return json(400, { error: qCheck.error, attribution: ATTRIBUTION });
      const rawAmt = u.searchParams.get("amountUsd");
      let amountUsd: number | undefined;
      if (rawAmt !== null && rawAmt.trim() !== "") {
        const n = Number(rawAmt);
        if (!Number.isFinite(n) || n <= 0) {
          return json(400, { error: "amountUsd must be a positive number", attribution: ATTRIBUTION });
        }
        amountUsd = clampPriceCheckAmount(n);
      }
      return json(200, await sentinel.checkSwapPrice(qCheck.value, amountUsd));
    }
    if (u.pathname === "/compare") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const raw = u.searchParams.get("q") ?? "";
      if (raw.length > 800) return json(400, { error: "q exceeds maximum length", attribution: ATTRIBUTION });
      const targets = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
      if (targets.length < 2 || targets.length > 5) {
        return json(400, { error: "q must contain 2 to 5 comma-separated token mints or queries", attribution: ATTRIBUTION });
      }
      for (const t of targets) {
        const check = validateTarget(t);
        if (!check.ok) return json(400, { error: check.error, attribution: ATTRIBUTION });
      }
      return json(200, await sentinel.compare(targets));
    }
    if (u.pathname === "/scan") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const lim = clampLimit(u.searchParams.get("limit"), 10, 50);
      const rawMode = (u.searchParams.get("mode") ?? "all").trim().toLowerCase();
      if (!VALID_SCAN_MODES.has(rawMode as ScanMode)) {
        return json(400, { error: "mode must be one of: all, new, trending, megafilter", attribution: ATTRIBUTION });
      }
      const minRes = parseOptionalNonNegNumber(u.searchParams.get("minReserveUsd"), "minReserveUsd");
      if (!minRes.ok) return json(400, { error: minRes.error, attribution: ATTRIBUTION });
      const minVol = parseOptionalNonNegNumber(u.searchParams.get("minVolume24hUsd"), "minVolume24hUsd");
      if (!minVol.ok) return json(400, { error: minVol.error, attribution: ATTRIBUTION });
      const rawSort = u.searchParams.get("sort");
      let sort: string | undefined;
      if (rawSort !== null && rawSort.trim() !== "") {
        const s = rawSort.trim();
        if (!isValidMegafilterSort(s)) {
          return json(400, {
            error: `sort must be one of: ${VALID_MEGAFILTER_SORTS.join(", ")}`,
            attribution: ATTRIBUTION,
          });
        }
        sort = s;
      }
      const scanOpts = {
        mode: rawMode as ScanMode,
        minReserveUsd: minRes.value,
        minVolume24hUsd: minVol.value,
        sort,
      };
      return json(200, await withScanFallback(
        () => sentinel.scan(lim, 1_000, scanOpts),
        o.demoSentinel ? () => o.demoSentinel!.scan(lim, 1_000, scanOpts) : undefined,
      ));
    }
    if (u.pathname === "/premium/analyze") {
      if (req.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const cfg: X402Config = { ...o.x402, payTo: effPayTo, priceUsdc: effPriceUsdc, resource: u.toString() };
      const sigHdr = req.headers.get("payment-signature")?.trim();
      const legacyHdr = req.headers.get("x-payment")?.trim();
      const hdr = sigHdr || legacyHdr || undefined;
      if (!hdr) {
        if (!cfg.payTo) return json(503, { error: "premium paywall not configured (X402_PAY_TO)", attribution: ATTRIBUTION });
        return paymentRequiredResponse(cfg, CORS);
      }
      const qCheck = validateTarget(u.searchParams.get("q"));
      if (!qCheck.ok) return json(400, { error: qCheck.error, attribution: ATTRIBUTION });
      if (!cfg.payTo) {
        return json(503, { error: "premium paywall not configured (X402_PAY_TO)", attribution: ATTRIBUTION });
      }
      const verified = await verifyPaymentDetailed(hdr, cfg);
      if (!verified.ok) {
        if (!cfg.payTo) return json(503, { error: "premium paywall not configured (X402_PAY_TO)", attribution: ATTRIBUTION });
        return paymentRequiredResponse(cfg, CORS, verified.error);
      }
      const dossier = await sentinel.analyze(qCheck.value, "premium");
      const settled = await settlePayment(hdr, cfg);
      if (!settled.ok) {
        return settlementFailedResponse(cfg, settled.error, CORS);
      }
      return json(200, dossier, {
        "PAYMENT-RESPONSE": settled.headerValue,
        "X-PAYMENT-RESPONSE": settled.headerValue,
      });
    }
    if (u.pathname === "/mcp") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "method not allowed", attribution: ATTRIBUTION }), {
          status: 405,
          headers: { "content-type": "application/json", allow: "POST, OPTIONS", ...CORS },
        });
      }
      const bodyRead = await readBodyWithLimit(req);
      if (!bodyRead.ok) {
        return json(413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body exceeds 64KB limit" } });
      }
      const rawBody = bodyRead.text;
      /* eslint-disable @typescript-eslint/no-explicit-any */
      let m: Record<string, any>;
      try {
        const parsed = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
        }
        m = parsed as Record<string, any>;
      } catch {
        return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      }
      if (m.jsonrpc !== "2.0" || typeof m.method !== "string" || !m.method) {
        const errId = m.id === null || typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
        return json(400, { jsonrpc: "2.0", id: errId, error: { code: -32600, message: "Invalid Request" } });
      }
      if (m.id !== undefined && m.id !== null && typeof m.id !== "string" && typeof m.id !== "number") {
        return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      }
      if (m.id === undefined) {
        return new Response(null, { status: 202, headers: CORS });
      }
      if (m.method.startsWith("notifications/")) {
        return json(400, { jsonrpc: "2.0", id: m.id, error: { code: -32600, message: "Notifications must not include id" } });
      }
      const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: m.id, result });
      const rpcErr = (code: number, message: string) => json(200, { jsonrpc: "2.0", id: m.id, error: { code, message } });

      if (m.method === "initialize") {
        const reqVer = typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "";
        const protocolVersion = SUPPORTED_MCP_VERSIONS.has(reqVer) ? reqVer : DEFAULT_MCP_VERSION;
        return reply({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "coingecko-longtail-agent", title: "Solana Long-Tail Sentinel", version: VERSION },
          instructions:
            "Read-only Solana long-tail due-diligence, Why-It-Moved OHLCV forensics, and Pre-Trade Swap Price-Check Gate powered by CoinGecko Onchain API, Solana JSON-RPC, and Jupiter USDC quotes. Always preserve 'Data by CoinGecko API' attribution and grounded citations[].",
        });
      }
      if (m.method === "ping") return reply({});
      if (m.method === "tools/list") return reply({ tools: TOOLS });
      if (m.method === "resources/list") return reply({ resources: [] });
      if (m.method === "prompts/list") return reply({ prompts: [] });
      if (m.method === "tools/call") {
        const a = (m.params?.arguments && typeof m.params.arguments === "object" ? m.params.arguments : {}) as Record<string, unknown>;
        const toolName = m.params?.name;
        if (toolName === "compare_longtail_tokens") {
          const rawTargets: string[] = Array.isArray(a.targets) ? a.targets.map(String) : typeof a.targets === "string" ? a.targets.split(",") : [];
          const targets = [...new Set<string>(rawTargets.map((t) => t.trim()).filter(Boolean))];
          if (targets.length < 2 || targets.length > 5) {
            return rpcErr(-32602, "targets must contain 2 to 5 distinct token mints or queries");
          }
          for (const t of targets) {
            const check = validateTarget(t);
            if (!check.ok) return rpcErr(-32602, check.error);
          }
          try {
            const out = await sentinel.compare(targets);
            return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return reply({ content: [{ type: "text", text: JSON.stringify({ error: msg, attribution: ATTRIBUTION }) }], isError: true });
          }
        }
        if (toolName === "scan_longtail") {
          const lim = clampLimit(a.limit, 10, 50);
          const rawMode = a.mode === undefined || a.mode === null ? "all" : String(a.mode).trim().toLowerCase();
          if (!VALID_SCAN_MODES.has(rawMode as ScanMode)) {
            return rpcErr(-32602, "mode must be one of: all, new, trending, megafilter");
          }
          const minRes = parseOptionalNonNegNumber(a.minReserveUsd, "minReserveUsd");
          if (!minRes.ok) return rpcErr(-32602, minRes.error);
          const minVol = parseOptionalNonNegNumber(a.minVolume24hUsd, "minVolume24hUsd");
          if (!minVol.ok) return rpcErr(-32602, minVol.error);
          let sort: string | undefined;
          if (a.sort !== undefined && a.sort !== null && String(a.sort).trim() !== "") {
            if (typeof a.sort !== "string" || !isValidMegafilterSort(a.sort.trim())) {
              return rpcErr(-32602, `sort must be one of: ${VALID_MEGAFILTER_SORTS.join(", ")}`);
            }
            sort = a.sort.trim();
          }
          const scanOpts = {
            mode: rawMode as ScanMode,
            minReserveUsd: minRes.value,
            minVolume24hUsd: minVol.value,
            sort,
          };
          try {
            const out = await withScanFallback(
              () => sentinel.scan(lim, 1_000, scanOpts),
              o.demoSentinel ? () => o.demoSentinel!.scan(lim, 1_000, scanOpts) : undefined,
            );
            return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return reply({ content: [{ type: "text", text: JSON.stringify({ error: msg, attribution: ATTRIBUTION }) }], isError: true });
          }
        }
        if (toolName === "check_swap_quote") {
          const check = validateTarget(typeof a.target === "string" ? a.target : a.target == null ? "" : String(a.target));
          if (!check.ok) return rpcErr(-32602, check.error === "q required" ? "target is required" : check.error);
          let amountUsd: number | undefined;
          if (a.amountUsd !== undefined && a.amountUsd !== null && a.amountUsd !== "") {
            const n = Number(a.amountUsd);
            if (!Number.isFinite(n) || n <= 0) return rpcErr(-32602, "amountUsd must be a positive number");
            amountUsd = clampPriceCheckAmount(n);
          }
          try {
            const out = await sentinel.checkSwapPrice(check.value, amountUsd);
            return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return reply({ content: [{ type: "text", text: JSON.stringify({ error: msg, attribution: ATTRIBUTION }) }], isError: true });
          }
        }
        if (toolName === "analyze_token") {
          const check = validateTarget(typeof a.target === "string" ? a.target : a.target == null ? "" : String(a.target));
          if (!check.ok) return rpcErr(-32602, check.error === "q required" ? "target is required" : check.error);
          try {
            const out = freeView(await sentinel.analyze(check.value, "free"));
            return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return reply({ content: [{ type: "text", text: JSON.stringify({ error: msg, attribution: ATTRIBUTION }) }], isError: true });
          }
        }
        if (toolName === "explain_price_move") {
          const check = validateTarget(typeof a.target === "string" ? a.target : a.target == null ? "" : String(a.target));
          if (!check.ok) return rpcErr(-32602, check.error === "q required" ? "target is required" : check.error);
          try {
            const out = await sentinel.explainMove(check.value);
            return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return reply({ content: [{ type: "text", text: JSON.stringify({ error: msg, attribution: ATTRIBUTION }) }], isError: true });
          }
        }
        return rpcErr(-32602, "unknown tool");
      }
      return rpcErr(-32601, "method not found");
    }
    return json(404, { error: "not found" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (actionRoute) {
      if (msg.startsWith("No Solana pool found")) return actionsJson(404, { message: msg });
      if (/HTTP (401|403|429|5\d\d)|network error/i.test(msg)) {
        return actionsJson(503, { message: `Upstream Solana/market telemetry unavailable (${msg})` });
      }
      return actionsJson(500, { message: msg });
    }
    if (msg.startsWith("No Solana pool found")) return json(404, { error: msg, attribution: ATTRIBUTION });
    if (/HTTP (401|403|429|5\d\d)|network error/i.test(msg)) {
      return json(503, { error: `All live market data upstreams unavailable (${msg})`, attribution: ATTRIBUTION, dataSource: "unavailable" });
    }
    return json(500, { error: msg, attribution: ATTRIBUTION });
  }
}
