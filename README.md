# Solana Long-Tail Alpha & Risk Sentinel (`v0.5.1`)

[![xgbtxy/coingecko-longtail-agent MCP server](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent/badges/score.svg)](https://glama.ai/mcp/servers/xgbtxy/coingecko-longtail-agent)

> **Data by CoinGecko API** — Superteam x CoinGecko "Long Tail" Hackathon, **AI Agents track**.

- **Live Demo & Interactive 3-Min Judge Terminal UI**: https://coingecko-longtail-agent.yan8925298.workers.dev (live **CoinGecko Analyst Pro API** Solana queries + `?demo=1` deterministic fixture mode)
- **Solana Actions & Blinks v2 Manifest**: [/actions.json](https://coingecko-longtail-agent.yan8925298.workers.dev/actions.json) · [/api/actions/attest](https://coingecko-longtail-agent.yan8925298.workers.dev/api/actions/attest) · [/api/actions/price-check](https://coingecko-longtail-agent.yan8925298.workers.dev/api/actions/price-check)
- **x402 v2 Discovery, OpenAPI 3.1 & `llms.txt`**: [/.well-known/x402](https://coingecko-longtail-agent.yan8925298.workers.dev/.well-known/x402) · [/openapi.json](https://coingecko-longtail-agent.yan8925298.workers.dev/openapi.json) · [/llms.txt](https://coingecko-longtail-agent.yan8925298.workers.dev/llms.txt)
- **HD Demo Video (44s Live Walkthrough)**: https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.5.0/coingecko-longtail-demo-v0.5.0.mp4
- **x402scan Verified Listing (Solana USDC v2, 0 errors / 0 warnings)**: https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- **Official MCP Registry (`v0.5.1`)**: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)

## Screenshots (`v0.5.0` Live Agent Terminal UI)
![1. Live CoinGecko Analyst Pro Megafilter Scan](./docs/screenshots/megafilter-scan.png)
![2. Why Did It Move? Dual SVG OHLCV & Wash-Trade Forensics](./docs/screenshots/why-moved-forensics.png)
![3. Pre-Trade Swap Price-Check Gate & Unsigned Memo v2](./docs/screenshots/price-check-citations.png)
![4. Solana Actions & Blinks v2 Inspector (Unsigned Legacy Tx)](./docs/screenshots/solana-blink-x402-mcp.png)

An autonomous, 100% read-only due-diligence, **"Why Did It Move?"** attribution, **Pre-Trade Swap Price-Check Gate**, and **Solana Actions / Blinks v2** agent running live on **CoinGecko Analyst Pro Onchain API (`pro-api.coingecko.com`)**. It fuses **8 CoinGecko Onchain endpoints** (including Analyst Pro exclusive `/onchain/pools/megafilter`, GT Trust Score & honeypot/dev-holding token intel, 12-hour OHLCV candles, and wallet-level swap tape forensics) with **Solana Mainnet JSON-RPC** SPL authority/holder inspection and **Jupiter USDC swap quotes** — backing **core market, security, OHLCV, swap-forensic, RPC, and quote metrics with structured source citations (`citations[]`)** and serializing **unsigned Solana Legacy Memo v2 attestation transactions** with zero private keys.

## What's New in `v0.5.1` (Top-3 Podium Edition)
1. **8 CoinGecko Analyst Pro Onchain Endpoints incl. Exclusive `megafilter` (`/onchain/pools/megafilter`)**:
   - Adds `megafilterSolanaPools` (`GET /scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000&limit=10` & MCP `scan_longtail` `mode: "megafilter"`), screening Solana DEX liquidity pools by reserve depth, 24h USD volume, and trending momentum directly via CoinGecko Analyst Pro (`pro-api.coingecko.com/api/v3/onchain/pools/megafilter`), with automatic public/offline fallback, `Pro /onchain/pools/megafilter` badge, and grounded `CG-SCAN-FEED` citations rendered in the UI.
   - Continues deep integration across `tokens/{mint}/info` (`gt_score`, `is_honeypot`, `developer_holding_percentage`, launchpad graduation), `pools/{pool}/ohlcv/hour` (`GET /why-moved` 12h volume-surge regimes), and `pools/{pool}/trades` (round-trip ping-pong wash-bot forensics).
2. **Calibrated Pre-Trade Swap Price-Check Gate (`GET /price-check` & 5th MCP Tool `check_swap_quote`)**:
   - Directly implements pre-trade price-check protection for autonomous trading agents: compares live **CoinGecko Onchain spot USD price** (`coingeckoSpotUsd`) against a live read-only **Jupiter USDC swap quote** (`jupiterExecUsd`) for `amountUsd` (`$50..$100,000`, default `$1,000`).
   - Computes `gapBps`, `priceImpactPct`, `verdict` (`SAFE` `<= 150 bps` & `LOW` risk with verified Solana RPC SPL mint authorities, CoinGecko telemetry, and no hard flags; `WARN` `150–500 bps`, `MEDIUM`/`HIGH` risk, `> 1.5%` price impact, missing Solana RPC authority check, `gt_verified=false` & `gt_score < 50`, or hard structural/authority/high-severity wash flags; `BLOCK` `> 500 bps`, `> 5%` price impact, `< $5,000` liquidity, honeypot / `CRITICAL` / no route), `reasons[]`, `citations[]` (`[CG-POOL-*]`, `[JUP-QUOTE-*]`), and an unsigned Memo v2 SHA-256 attestation.
3. **Real Spec-Compliant Solana Actions & Blinks v2 (`GET /actions.json`, `GET/POST /api/actions/attest` & `/api/actions/price-check`)**:
   - Serves `/actions.json`, `/api/actions/attest` (Risk Audit Memo Proof), and `/api/actions/price-check` (Pre-Trade Swap-Gate Memo Proof) with full Actions v2 headers (`X-Action-Version: 2.1.3`, `X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, `OPTIONS` preflight CORS) and `/icon.svg`.
   - Zero heavy SDK bloat and **zero server private keys**: `src/solana-tx.ts` implements a pure-TypeScript Base58 codec, `compact-u16` short-vec encoder/decoder, and **Solana Legacy Message & Unsigned Transaction serializer**, returning a valid Base64 transaction (`[1 empty 64B sig slot][header 1,0,1][feePayer, MemoSq4g...][32B blockhash][Memo v2 UTF-8 SHA-256 proof]`) ready for any Blink wallet to sign.
4. **Upgraded Interactive 3-Minute Judge Showcase UI & 5-Tool Streamable HTTP MCP (`/mcp`)**:
   - Adds a 5-step **"Judge 3-Min Showcase"** strip in `GET /` covering Megafilter Live Scan, Why-It-Moved + Wash Forensics, `$2,500` Pre-Trade Price Check, interactive Solana Action / Blink Memo v2 Inspector (`Action 1: Risk Audit Proof`, `Action 2: Swap-Gate Proof`, `dial.to` URL + 1-click unsigned tx builder), and live Solana USDC `x402 v2` HTTP `402` challenge + 5 annotated MCP tools (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`, `check_swap_quote`).

## How CoinGecko API is Used (8 Onchain Endpoints)
- **Analyst Pro Exclusive Megafilter (`src/coingecko.ts`)**: `/onchain/pools/megafilter?networks=solana&include=base_token,quote_token,dex&sort=...&reserve_in_usd_min=...&h24_volume_usd_min=...`.
- **Pool Discovery & Market Telemetry**: `/networks/solana/new_pools`, `/networks/solana/trending_pools`, `/networks/solana/tokens/{mint}/pools`, and `/search/pools?network=solana`.
- **Token Security & Profile Intel**: `/networks/solana/tokens/{mint}/info` (`gt_score`, `is_honeypot`, `developer_holding_percentage`, `holders`, `websites`, `twitter_handle`, `launchpad_details`).
- **"Why Did It Move?" Hourly OHLCV**: `/networks/solana/pools/{pool}/ohlcv/hour?limit=12` (hourly open/high/low/close + USD volume surge ratio).
- **Wallet-Level Swap Forensics**: `/networks/solana/pools/{pool}/trades` (`tx_from_address` ping-pong wash detection, top-wallet volume share, net buy/sell order flow, `is_anomalous`).
- **Attribution**: Every UI header/footer, visual card, SVG badge, Markdown dossier, JSON API payload, `/llms.txt`, and MCP tool response prominently displays **`Data by CoinGecko API`**.

## How Solana is Used
- **Solana Actions & Blinks v2 (`src/solana-tx.ts`, `src/app.ts`)**: Exposes `/actions.json`, `GET/POST /api/actions/attest`, and `GET/POST /api/actions/price-check` (`X-Action-Version: 2.1.3`), validating 32-byte Base58 fee-payer pubkeys, fetching `getLatestBlockhash`, and serializing spec-compliant unsigned Base64 Solana Legacy transactions invoking SPL Memo v2 (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`).
- **Multi-RPC SPL Mint & Holder Inspection (`src/solana.ts`)**: Calls Solana JSON-RPC (`getAccountInfo` `jsonParsed`, `getTokenLargestAccounts`) with automatic multi-endpoint failover for on-chain authority and holder checks (plus `getLatestBlockhash` when assembling unsigned Blink transactions).
- **Pre-Trade Price Check & 3-Tier Jupiter Exit Simulation (`src/jupiter.ts`)**: Queries read-only Jupiter swap quotes into Solana USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) for pre-trade `gapBps` gating (`$50..$100K`) and 3-tier exit depth (`$500 / $2,500 / $10,000`).
- **Solana USDC x402 v2 Paywall (`src/x402.ts`)**: Gates `/premium/analyze` behind an x402 v2 HTTP `402` challenge (`PAYMENT-REQUIRED` header) accepting native Solana USDC (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) with fail-closed `/verify` + `/settle`.

## Architecture
```mermaid
flowchart LR
  CG["CoinGecko Pro Onchain (8 Endpoints incl. Megafilter)"] --> D["Megafilter + GT Intel + 12h OHLCV + Swaps"]
  RPC["Solana Multi-RPC"] --> V["SPL Authorities, Holders & Blockhash"]
  JUP["Jupiter Quote API"] --> X["Pre-Trade Price Check & 3-Tier Exit Curve"]
  D --> R["Deterministic Risk, Why-It-Moved & Swap Gate"]
  V --> R
  X --> R
  R --> CIT["Zero-Hallucination Citations + Memo v2"]
  CIT --> UI["3-Min Judge Terminal UI (Dual SVG + Blink Builder)"]
  CIT --> BLINK["Solana Actions / Blinks v2 (/actions.json + /api/actions/attest + /api/actions/price-check)"]
  CIT --> HTTP["REST: /scan · /analyze · /why-moved · /price-check · /compare"]
  CIT --> PAY["/premium/analyze (x402 v2 Solana USDC)"]
  CIT --> MCP["MCP /mcp (5 Annotated Tools)"]
```

## Setup & Local Verification
```bash
npm install
cp .env.example .env     # optional: COINGECKO_API_KEY, COINGECKO_PLAN=pro, SOLANA_RPC_URL, X402_*
npm run typecheck && npm test   # deterministic offline unit + HTTP + MCP + x402 + Actions/Blinks suite
npm run test:live               # optional live smoke test (CoinGecko Onchain + Solana RPC + Jupiter + deployed Worker)
npm run demo                    # offline deterministic CRITICAL dossier with citations & Memo v2
```

## CLI
```bash
npx tsx src/cli.ts scan [limit] [--megafilter] [--offline] [--json]
npx tsx src/cli.ts analyze <mint|query> [--premium] [--offline] [--json]
npx tsx src/cli.ts why-moved <mint|query> [--offline] [--json]
npx tsx src/cli.ts price-check <mint|query> [amountUsd] [--offline] [--json]
npx tsx src/cli.ts compare <mint1,mint2,...> [--offline] [--json]
npx tsx src/cli.ts serve [--offline]        # HTTP + Visual Terminal + Actions/Blinks + MCP on $PORT (8787)
```

## HTTP & MCP Endpoints
- `GET /` — Zero-dependency Interactive 3-Minute Judge Terminal UI (5-button Showcase strip, Dual SVG charts, Pre-Trade Price-Check Gate, Solana Blink Inspector & 1-click unsigned tx builder, Grounded Citations table)
- `GET /scan?mode=megafilter&minReserveUsd=10000&minVolume24hUsd=5000&limit=10` — Ranked Solana pools via CoinGecko Analyst Pro Megafilter or `mode=all|new|trending` (`?demo=1` for offline fixtures)
- `GET /analyze?q=<mint|query>` — Free risk summary, GT Trust Score, OHLCV "Why Did It Move?" brief, swap forensics, 3-tier exit curve, `citations[]`, and Memo v2 attestation
- `GET /why-moved?q=<mint|query>` — Focused "Why Did It Move?" cited price & order-flow catalyst attribution
- `GET /price-check?q=<mint|query>&amountUsd=1000` — Pre-trade CoinGecko spot vs Jupiter USDC swap quote gate (`SAFE | WARN | BLOCK`, `gapBps`, `citations[]`, Memo v2)
- `GET /compare?q=<m1>,<m2>[,<m3>...]` — Side-by-side comparison matrix for 2–5 tokens (`recommendedPick` + `highestRiskWarning`)
- `GET /actions.json` · `GET/POST /api/actions/attest?q=<mint>` · `GET/POST /api/actions/price-check?q=<mint>&amountUsd=2500` — Solana Actions & Blinks v2 (`X-Action-Version: 2.1.3`) returning unsigned Base64 Solana Legacy Memo v2 transactions
- `GET /premium/analyze?q=<mint>` — Full dossier gated by **x402 v2 Solana USDC** (`HTTP 402` + `PAYMENT-REQUIRED`)
- `POST /mcp` — Streamable HTTP MCP JSON-RPC 2.0 (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`, `check_swap_quote`)
- `GET /llms.txt` · `GET /.well-known/x402` · `GET /openapi.json` · `GET /icon.svg` · `GET /health`

## Security & Non-Custodial Guarantee
100% read-only & non-custodial: zero private keys, zero seed phrases, zero server-side transaction signing. Solana Actions `/api/actions/attest` and `/api/actions/price-check` emit unsigned Legacy transactions (`64` zero signature bytes) signed exclusively by the user's own wallet. `.env` is git-ignored; `X402_PAY_TO` holds only a public Solana recipient address. Heuristic analysis only — not financial advice.

*Built Dec 2026 for the Superteam x CoinGecko Long Tail Hackathon (AI Agents track).*
