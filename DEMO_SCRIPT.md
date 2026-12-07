# DEMO_SCRIPT (150s Judge Walkthrough — Superteam x CoinGecko Long Tail Hackathon · `v0.4.0`)

**0:00–0:15 — Hook & Live CoinGecko Analyst Pro Attribution**
Open `https://coingecko-longtail-agent.yan8925298.workers.dev`. Point out the **`Data by CoinGecko API`** badge and **`0 Keys · Non-Custodial`** pill:
> "Long-tail Solana pools routinely advertise `$60K+` paper liquidity and millions in 24h volume that evaporate the instant an agent tries to sell. Solana Long-Tail Sentinel `v0.4.0` fuses **7 CoinGecko Analyst Pro Onchain endpoints**, Solana Mainnet RPC checks, and a **3-tier Jupiter USDC exit curve** — with **zero hallucinated figures** and 100% cited source telemetry."

**0:15–0:45 — Live Pro Scan & Multi-Pool Compare (`GET /scan` -> `Compare Selected`)**
1. Click **`Scan Live Solana Pools`** — show live `coingecko-pro` emerging/trending Solana pools ranked by risk-adjusted opportunity.
2. Click **`Select Top 3`** -> **`Compare Selected`** (or click **`Demo: RUGGY vs SOLID Compare`**) to rank candidates side-by-side:
   - **`SOLID / SOL` (`#1 SAFE LEADER`)**: `LOW` risk (`0/100`), GT Score `86.4`, `maxSafeExitUsd = $10,000`, `1.00x` paper/real depth.
   - **`WASHY / SOL` (`#2`)**: `$60K` paper liquidity vs. `$8K` real depth (`7.50x` paper trap!), `3` ping-pong wash wallets, safe only at `$500` (`38.5%` slippage at `$2.5K`, `71.4%` at `$10K`).
   - **`RUGGY / SOL` (`#3 TRAP ALERT`)**: `CRITICAL` (`100/100`), CoinGecko `is_honeypot = YES`, `42.5%` dev holding, active mint & freeze authorities.

**0:45–1:25 — "Why Did It Move?" OHLCV Forensics & Zero-Hallucination Citations (`GET /why-moved` & `/analyze`)**
1. Click **`Demo: Why WASHY Moved (OHLCV)`** — show the **inline SVG CoinGecko Hourly OHLCV Price & Volume Surge Chart** (`WASH_CHURN_SPIKE`, `6.67x` hourly volume surge, `3` round-trip ping-pong wash bots caught directly from CoinGecko `/pools/{pool}/trades`).
2. Click **`Full Exit-Liquidity Dossier`** — highlight both SVG charts together (**Paper-vs-Real Exit Curve** + **Hourly OHLCV Trajectory**) and scroll to the **Grounded Source Citations (`12 Verified API/RPC Traces · Zero Hallucination`)** table showing exact endpoints and JSON field paths (`[CG-POOL-*]`, `[CG-INFO-*]`, `[CG-OHLCV-*]`, `[CG-TRADES-*]`, `[SOL-RPC-*]`, `[JUP-EXIT-*]`).
3. Click **`Copy Memo v2 JSON`** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`) to show zero-key on-chain decision anchoring.

**1:25–2:15 — Native Solana USDC `x402 v2` Paywall & 4-Tool Streamable HTTP MCP**
1. Click **`Inspect x402 402 Challenge`** — show the live `HTTP 402` card (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, `$0.02 USDC`, fail-closed `/verify` -> `/settle` + Base64 `PAYMENT-RESPONSE`, verified on `x402scan` with `0` errors).
2. Click **`Copy MCP Config`** and open `/llms.txt` — any Claude, Cursor, or autonomous agent connects to `/mcp` (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`).

**2:15–2:30 — Close**
> "7 CoinGecko Analyst Pro Onchain endpoints, 100% cited zero-hallucination telemetry, 3-tier real Jupiter exit depth, zero private keys, and native Solana USDC x402 + MCP."
