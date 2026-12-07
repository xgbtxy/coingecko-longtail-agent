# Solana Long-Tail Alpha & Risk Sentinel (`v0.3.2`)

[![xgbtxy/coingecko-longtail-agent MCP server](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent/badges/score.svg)](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent)

> **Data by CoinGecko API** — Superteam x CoinGecko "Long Tail" Hackathon, **AI Agents track**.

- **Live Demo & Interactive Agent Terminal UI**: https://coingecko-longtail-agent.yan8925298.workers.dev (live Solana queries + `?demo=1` deterministic fixture mode)
- **x402 v2 Discovery, OpenAPI 3.1 & `llms.txt`**: [/.well-known/x402](https://coingecko-longtail-agent.yan8925298.workers.dev/.well-known/x402) · [/openapi.json](https://coingecko-longtail-agent.yan8925298.workers.dev/openapi.json) · [/llms.txt](https://coingecko-longtail-agent.yan8925298.workers.dev/llms.txt)
- **x402scan Verified Listing (Solana USDC v2, 0 errors / 0 warnings)**: https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- **Official MCP Registry (`v0.3.2`)**: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)

## Screenshots (Live Agent Terminal UI)
![Solana Long-Tail Pool Scan](./docs/screenshots/scan-pools.png)
![CRITICAL Risk & Exit-Liquidity Analysis](./docs/screenshots/analyze-critical.png)

An autonomous, read-only due-diligence agent that discovers emerging Solana pools via **CoinGecko Onchain (GeckoTerminal) API**, scores structural rug & wash-trade anomalies, cross-checks SPL mints on **Solana JSON-RPC**, simulates **3-tier real USDC exit depth (`$500 / $2,500 / $10,000`)** via Jupiter quotes, compares 2–5 tokens side-by-side, and emits an **unsigned Solana Memo v2 SHA-256 attestation**. Exposed as **Interactive Web UI**, **CLI**, **REST API**, **`/llms.txt`**, and **Streamable HTTP MCP server (`/mcp`)**, with a native **Solana USDC x402 v2 paywall** on `/premium/analyze`.

## What's New in `v0.3.2`
1. **Zero-Downtime Keyless Resilience (Cloudflare Edge Cache + Live DexScreener Solana Fallback)**: CoinGecko Onchain / Pro API remains Priority #1 (`Data by CoinGecko API`) with 60s Cloudflare Workers `caches.default` edge caching; when keyless CoinGecko/GeckoTerminal rate limits (`429`/`401`/`5xx`) occur, live Solana scans and token queries automatically switch to real-time **DexScreener Solana API** + **Jupiter Quote API** with honest `dataSource` and `fallbackNotice` provenance across REST and MCP (never overwriting real tokens with 3-coin offline fixtures).
2. **Full Fail-Closed x402 v2 Settlement (`verify` -> `settle` + `PAYMENT-RESPONSE`)**: `/premium/analyze` verifies payments via facilitator `/verify`, executes the premium analysis, then settles via `/settle` (fail-closed on any settlement rejection without releasing paid content) and returns a standard Base64 `PAYMENT-RESPONSE` receipt header.
3. **Full Streamable HTTP MCP 2025-06-18 Compliance & Glama A-Grade Polish**: Proper `HTTP 202 Accepted` (empty body) for `notifications/initialized` and all JSON-RPC notifications, `ping`, `resources/list`, `prompts/list`, `-32700 Parse error` on malformed JSON, negotiated `protocolVersion`, explicit `capabilities.tools.listChanged`, plus standard `title` and read-only `annotations` on all 3 MCP tools (`analyze_token`, `scan_longtail`, `compare_longtail_tokens`) with preserved `dataSource`/`fallbackNotice` provenance.
4. **3-Tier Real Exit-Liquidity Depth Curve (`$500 / $2,500 / $10,000`), Multi-Pool Compare (`GET /compare`), & Zero-CDN Visual Agent Terminal (`GET /`)**: Simulates progressive sell sizes into Solana USDC to compute `maxSafeExitUsd` and `paperVsRealRatio`, ranks 2–5 tokens with `recommendedPick` / `highestRiskWarning`, and renders inline SVG depth charts with copyable Memo v2 & MCP config snippets.

## How CoinGecko API is Used
- **Discovery & Market Telemetry (`src/coingecko.ts`)**: Queries CoinGecko Onchain endpoints (`/networks/solana/new_pools`, `/networks/solana/trending_pools`, `/networks/solana/tokens/{mint}/pools`, and `/search/pools?network=solana`) for spot price, FDV, market cap, reported reserve (`reserve_in_usd`), 24h volume, buyer/seller counts, and 1h/24h price deltas.
- **Plan, Caching & Resilience**: Supports Demo (`x-cg-demo-api-key`) and Pro (`x-cg-pro-api-key`) plans via `COINGECKO_API_KEY` + `COINGECKO_PLAN`, 60s Cloudflare Workers `caches.default` edge caching, scan-to-analyze pool memory, keyless GeckoTerminal v2 + real-time DexScreener Solana fallback (preserving `dataSource` and `fallbackNotice`), and deterministic offline fixtures (`--offline` / `?demo=1`).
- **Attribution**: Every UI header/footer, visual card, Markdown dossier, JSON API payload, `/llms.txt`, and MCP tool response prominently displays **`Data by CoinGecko API`**.

## How Solana is Used
- **SPL Mint & Holder Inspection (`src/solana.ts`)**: Calls Solana JSON-RPC (`getAccountInfo` `jsonParsed` + `getTokenLargestAccounts`) to inspect decimals, supply, active `mintAuthority` / `freezeAuthority` rug vectors, and top-1 / top-10 holder concentration.
- **3-Tier Jupiter Exit-Liquidity Simulation (`src/jupiter.ts`)**: Queries read-only Jupiter swap quotes into Solana USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) across `$500`, `$2,500`, and `$10,000` exits to compute `worstSlippagePct`, `maxSafeExitUsd`, `impliedRealLiquidityUsd`, and `paperVsRealRatio` (`EXIT_SLIPPAGE` / `NO_EXIT_ROUTE`).
- **Verifiable Unsigned Solana Memo v2 Attestation (`src/memo.ts`)**: Hashes each canonical audit decision (SHA-256) into an **unsigned Solana Memo Program v2** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`) instruction so any wallet can anchor the audit trail on-chain with **zero private keys** held by the agent.
- **Solana USDC x402 v2 Paywall (`src/x402.ts`)**: Gates `/premium/analyze` behind an x402 v2 HTTP `402` challenge (`PAYMENT-REQUIRED` header) accepting native Solana USDC (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`), verifying via facilitator `/verify` and settling via `/settle` (fail-closed) with a Base64 `PAYMENT-RESPONSE` receipt header.

## Architecture
```mermaid
flowchart LR
  CG["CoinGecko Onchain API"] --> D["Discover & Compare Pools"]
  RPC["Solana JSON-RPC"] --> V["SPL Authorities & Top Holders"]
  JUP["Jupiter Quote API"] --> X["3-Tier Exit Curve ($500/$2.5K/$10K)"]
  D --> R["Deterministic Risk + Anomaly Engine"]
  V --> R
  X --> R
  R --> ATT["Unsigned Solana Memo v2 (SHA-256)"]
  ATT --> UI["Agent Terminal UI (SVG + Compare)"]
  ATT --> HTTP["REST: /scan · /analyze · /compare · /llms.txt"]
  ATT --> PAY["/premium/analyze (x402 v2 Solana USDC)"]
  ATT --> MCP["MCP /mcp (3 Tools)"]
```

## Setup & Local Verification
```bash
npm install
cp .env.example .env     # optional: COINGECKO_API_KEY, SOLANA_RPC_URL, X402_*
npm test && npm run typecheck
npm run demo             # offline deterministic CRITICAL dossier
```

## CLI
```bash
npx tsx src/cli.ts scan [limit] [--offline] [--json]
npx tsx src/cli.ts analyze <mint|query> [--premium] [--offline] [--json]
npx tsx src/cli.ts compare <mint1,mint2,...> [--offline] [--json]
npx tsx src/cli.ts serve [--offline]        # HTTP + Visual Terminal + MCP on $PORT (8787)
```

## HTTP & MCP Endpoints
- `GET /` — Zero-dependency Interactive Agent Terminal UI (SVG exit curve, pool multi-select compare, Memo v2 & MCP copy snippets)
- `GET /scan?limit=10` — Ranked emerging/trending Solana pools (`?demo=1` for offline fixtures)
- `GET /analyze?q=<mint|query>` — Free risk summary, 3-tier exit curve (`maxSafeExitUsd`, `paperVsRealRatio`), flags, and Memo v2 attestation
- `GET /compare?q=<m1>,<m2>[,<m3>...]` — Side-by-side comparison matrix for 2–5 tokens (`recommendedPick` + `highestRiskWarning`)
- `GET /premium/analyze?q=<mint>` — Full dossier gated by **x402 v2 Solana USDC** (`HTTP 402` + `PAYMENT-REQUIRED`; `X402_DEV_MODE=1` accepts `X-PAYMENT: dev-paid` for local testing)
- `POST /mcp` — Streamable HTTP MCP JSON-RPC 2.0 (`scan_longtail`, `analyze_token`, `compare_longtail_tokens`)
- `GET /llms.txt` · `GET /.well-known/x402` · `GET /openapi.json` · `GET /health`

## Security & Non-Custodial Guarantee
100% read-only: zero private keys, zero seed phrases, zero transaction signing. `.env` is git-ignored; `X402_PAY_TO` holds only a public Solana recipient address. Heuristic analysis only — not financial advice.

*Built Dec 2026 for the Superteam x CoinGecko Long Tail Hackathon (AI Agents track).*
