# Solana Long-Tail Alpha & Risk Sentinel (`v0.4.0`)

[![xgbtxy/coingecko-longtail-agent MCP server](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent/badges/score.svg)](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent)

> **Data by CoinGecko API** — Superteam x CoinGecko "Long Tail" Hackathon, **AI Agents track**.

- **Live Demo & Interactive Agent Terminal UI**: https://coingecko-longtail-agent.yan8925298.workers.dev (live **CoinGecko Analyst Pro API** Solana queries + `?demo=1` deterministic fixture mode)
- **x402 v2 Discovery, OpenAPI 3.1 & `llms.txt`**: [/.well-known/x402](https://coingecko-longtail-agent.yan8925298.workers.dev/.well-known/x402) · [/openapi.json](https://coingecko-longtail-agent.yan8925298.workers.dev/openapi.json) · [/llms.txt](https://coingecko-longtail-agent.yan8925298.workers.dev/llms.txt)
- **x402scan Verified Listing (Solana USDC v2, 0 errors / 0 warnings)**: https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- **Official MCP Registry (`v0.4.0`)**: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)

## Screenshots (Live Agent Terminal UI)
![Solana Long-Tail Pool Scan](./docs/screenshots/scan-pools.png)
![CRITICAL Risk & Exit-Liquidity Analysis](./docs/screenshots/analyze-critical.png)

An autonomous, 100% read-only due-diligence & **"Why Did It Move?"** attribution agent running live on **CoinGecko Analyst Pro Onchain API (`pro-api.coingecko.com`)**. It fuses **7 CoinGecko Onchain endpoints** (pool discovery, GT Trust Score & honeypot/dev-holding token intel, 12-hour OHLCV candles, and wallet-level swap tape forensics) with **Solana Mainnet JSON-RPC** SPL authority/holder inspection and **3-tier real USDC exit depth (`$500 / $2,500 / $10,000`)** via Jupiter quotes — backing **every single figure with explicit source citations (`citations[]`)** and an **unsigned Solana Memo v2 SHA-256 attestation**.

## What's New in `v0.4.0` (Top-3 Podium Edition)
1. **7-Endpoint CoinGecko Analyst Pro Deep Integration (`tokens/{mint}/info`, `pools/{pool}/ohlcv/hour`, `pools/{pool}/trades`)**:
   - **Token Security & GT Trust Intelligence**: Pulls CoinGecko's proprietary `gt_score` (`0–100`), `is_honeypot` flag, `developer_holding_percentage`, holder distribution (`top_10` / `rest`), verified social links, and Pump.fun/launchpad graduation telemetry (`HONEYPOT_FLAGGED`, `DEV_HOLDING_HIGH`, `LOW_GT_SCORE`, `UNVERIFIED_SOCIALS`).
   - **"Why Did It Move?" Cited OHLCV Catalyst Engine (`GET /why-moved` & MCP `explain_price_move`)**: Analyzes hourly OHLCV candles to compute multi-hour return, high/low volatility range, peak-vs-median hourly volume surge multiple (`volumeSurgeRatio`), and momentum regime (`BREAKOUT_SURGE`, `SELL_OFF_CAPITULATION`, `WASH_CHURN_SPIKE`, `STEADY_ACCUMULATION`), rendered as an **inline SVG 12h OHLCV Price & Volume Surge Chart**.
   - **Wallet-Level Swap Wash-Trade Forensics**: Inspects recent on-chain swaps (`tx_from_address`, `kind`, `volume_in_usd`, `is_anomalous`) to expose round-trip **ping-pong wash bots** buying and selling in the same window (`PING_PONG_WASH`), single-wallet volume dominance (`WALLET_VOLUME_DOMINANCE`), and anomalous swaps (`CG_ANOMALOUS_SWAPS`).
2. **Zero-Hallucination Grounded Citations Ledger (`citations[]`)**: Every `/analyze`, `/why-moved`, `/premium/analyze`, and MCP tool response includes an auditable `citations[]` array (`[CG-POOL-*]`, `[CG-INFO-*]`, `[CG-OHLCV-*]`, `[CG-TRADES-*]`, `[SOL-RPC-*]`, `[JUP-EXIT-*]`) tying every metric to its exact upstream endpoint, JSON field path, value, and UTC fetch timestamp.
3. **Zero-Downtime Edge Caching & Multi-Tier Resilience**: Runs live on CoinGecko Analyst Pro (`COINGECKO_PLAN=pro`) with 60s Cloudflare Workers `caches.default` edge caching, multi-RPC Solana failover, keyless GeckoTerminal v2 + DexScreener Solana fallback, and deterministic offline fixtures (`?demo=1` / `--offline`).
4. **Full Fail-Closed x402 v2 Solana USDC Settlement & 4-Tool Streamable HTTP MCP (`/mcp`)**: Verified on `x402scan` (`0 errors / 0 warnings`) with facilitator `/verify` -> `/settle` + Base64 `PAYMENT-RESPONSE` receipts, and 4 annotated read-only MCP tools (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`).

## How CoinGecko API is Used (7 Onchain Endpoints)
- **Pool Discovery & Market Telemetry (`src/coingecko.ts`)**: `/networks/solana/new_pools`, `/networks/solana/trending_pools`, `/networks/solana/tokens/{mint}/pools`, and `/search/pools?network=solana`.
- **Token Security & Profile Intel**: `/networks/solana/tokens/{mint}/info` (`gt_score`, `is_honeypot`, `developer_holding_percentage`, `holders`, `websites`, `twitter_handle`, `launchpad_details`).
- **"Why Did It Move?" Hourly OHLCV**: `/networks/solana/pools/{pool}/ohlcv/hour?limit=12` (hourly open/high/low/close + USD volume surge ratio).
- **Wallet-Level Swap Forensics**: `/networks/solana/pools/{pool}/trades` (`tx_from_address` ping-pong wash detection, top-wallet volume share, net buy/sell order flow, `is_anomalous`).
- **Attribution**: Every UI header/footer, visual card, Markdown dossier, JSON API payload, `/llms.txt`, and MCP tool response prominently displays **`Data by CoinGecko API`**.

## How Solana is Used
- **Multi-RPC SPL Mint & Holder Inspection (`src/solana.ts`)**: Calls Solana JSON-RPC (`getAccountInfo` `jsonParsed` + `getTokenLargestAccounts`) with automatic multi-endpoint failover to inspect decimals, supply, active `mintAuthority` / `freezeAuthority` rug vectors, and top-1 / top-10 holder concentration.
- **3-Tier Jupiter Exit-Liquidity Simulation (`src/jupiter.ts`)**: Queries read-only Jupiter swap quotes into Solana USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) across `$500`, `$2,500`, and `$10,000` exits to compute `worstSlippagePct`, `maxSafeExitUsd`, `impliedRealLiquidityUsd`, and `paperVsRealRatio`.
- **Verifiable Unsigned Solana Memo v2 Attestation (`src/memo.ts`)**: Hashes each canonical audit decision (SHA-256) into an **unsigned Solana Memo Program v2** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`) instruction (**zero private keys** held by the agent).
- **Solana USDC x402 v2 Paywall (`src/x402.ts`)**: Gates `/premium/analyze` behind an x402 v2 HTTP `402` challenge (`PAYMENT-REQUIRED` header) accepting native Solana USDC (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) with fail-closed `/verify` + `/settle`.

## Architecture
```mermaid
flowchart LR
  CG["CoinGecko Pro Onchain (7 Endpoints)"] --> D["Pools + GT Intel + 12h OHLCV + Swaps"]
  RPC["Solana Multi-RPC"] --> V["SPL Authorities & Top Holders"]
  JUP["Jupiter Quote API"] --> X["3-Tier Exit Curve ($500/$2.5K/$10K)"]
  D --> R["Deterministic Risk + Why-It-Moved Engine"]
  V --> R
  X --> R
  R --> CIT["Zero-Hallucination Citations + Memo v2"]
  CIT --> UI["Agent Terminal UI (Dual SVG + Citations)"]
  CIT --> HTTP["REST: /scan · /analyze · /why-moved · /compare"]
  CIT --> PAY["/premium/analyze (x402 v2 Solana USDC)"]
  CIT --> MCP["MCP /mcp (4 Annotated Tools)"]
```

## Setup & Local Verification
```bash
npm install
cp .env.example .env     # optional: COINGECKO_API_KEY, COINGECKO_PLAN=pro, SOLANA_RPC_URL, X402_*
npm test && npm run typecheck
npm run demo             # offline deterministic CRITICAL dossier with citations & Memo v2
```

## CLI
```bash
npx tsx src/cli.ts scan [limit] [--offline] [--json]
npx tsx src/cli.ts analyze <mint|query> [--premium] [--offline] [--json]
npx tsx src/cli.ts why-moved <mint|query> [--offline] [--json]
npx tsx src/cli.ts compare <mint1,mint2,...> [--offline] [--json]
npx tsx src/cli.ts serve [--offline]        # HTTP + Visual Terminal + MCP on $PORT (8787)
```

## HTTP & MCP Endpoints
- `GET /` — Zero-dependency Interactive Agent Terminal UI (Dual SVG charts: Paper-vs-Real Exit Curve + 12h OHLCV Volume Surge, Grounded Citations table, multi-pool compare, Memo v2 & MCP copy snippets)
- `GET /scan?limit=10` — Ranked emerging/trending Solana pools (`?demo=1` for offline fixtures)
- `GET /analyze?q=<mint|query>` — Free risk summary, GT Trust Score, OHLCV "Why Did It Move?" brief, swap forensics, 3-tier exit curve, `citations[]`, and Memo v2 attestation
- `GET /why-moved?q=<mint|query>` — Focused "Why Did It Move?" cited price & order-flow catalyst attribution
- `GET /compare?q=<m1>,<m2>[,<m3>...]` — Side-by-side comparison matrix for 2–5 tokens (`recommendedPick` + `highestRiskWarning`)
- `GET /premium/analyze?q=<mint>` — Full dossier gated by **x402 v2 Solana USDC** (`HTTP 402` + `PAYMENT-REQUIRED`)
- `POST /mcp` — Streamable HTTP MCP JSON-RPC 2.0 (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`)
- `GET /llms.txt` · `GET /.well-known/x402` · `GET /openapi.json` · `GET /health`

## Security & Non-Custodial Guarantee
100% read-only: zero private keys, zero seed phrases, zero transaction signing. `.env` is git-ignored; `X402_PAY_TO` holds only a public Solana recipient address. Heuristic analysis only — not financial advice.

*Built Dec 2026 for the Superteam x CoinGecko Long Tail Hackathon (AI Agents track).*
