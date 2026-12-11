# DEMO_SCRIPT (180s Judge Walkthrough — Superteam x CoinGecko Long Tail Hackathon · `v0.5.1`)

**0:00–0:15 — Hook & Live CoinGecko Analyst Pro Attribution**
Open `https://coingecko-longtail-agent.yan8925298.workers.dev`. Point out the **`Data by CoinGecko API`** badge and **`0 Keys · Non-Custodial`** pill:
> "Long-tail Solana pools routinely advertise `$60K+` paper liquidity and millions in 24h volume that evaporate the instant an agent tries to sell. Solana Long-Tail Sentinel `v0.5.1` fuses **8 CoinGecko Analyst Pro Onchain endpoints (incl. Megafilter)**, Solana Mainnet RPC checks, a **Pre-Trade Swap Price-Check Gate**, and **Solana Actions / Blinks v2** — with **zero hallucinated figures** and 100% cited source telemetry."

**0:15–0:45 — Live Pro Scan & Multi-Pool Compare (`GET /scan` -> `Compare Selected`)**
1. Click **`1. Megafilter Live Scan`** (or **`Scan Live Solana Pools`**) — show live `coingecko-pro` pools with the **`Pro /onchain/pools/megafilter`** badge and **`Grounded Source Citations`** trace (`CG-SCAN-FEED`) ranked by risk-adjusted opportunity.
2. Click **`Select Top 3`** -> **`Compare Selected`** (or click **`Demo: RUGGY vs SOLID Compare`**) to rank candidates side-by-side:
   - **`SOLID / SOL` (`#1 SAFE LEADER`)**: `LOW` risk (`0/100`), GT Score `86.4`, `maxSafeExitUsd = $10,000`, `1.00x` paper/real depth.
   - **`WASHY / SOL` (`#2`)**: `$60K` paper liquidity vs. `$8K` real depth (`7.50x` paper trap!), `3` ping-pong wash wallets, safe only at `$500` (`38.5%` slippage at `$2.5K`, `71.4%` at `$10K`).
   - **`RUGGY / SOL` (`#3 TRAP ALERT`)**: `CRITICAL` (`100/100`), CoinGecko `is_honeypot = YES`, `42.5%` dev holding, active mint & freeze authorities.

**0:45–1:25 — "Why Did It Move?" OHLCV Forensics & Zero-Hallucination Citations (`GET /why-moved` & `/analyze`)**
1. Click **`2. Why-It-Moved + Wash Forensics`** (runs `?demo=1` deterministic fixture `WASHY / SOL`) — show the **inline SVG CoinGecko Hourly OHLCV Price & Volume Surge Chart** (`WASH_CHURN_SPIKE`, `6.67x` rounded hourly volume surge (`$310K / $46.5K`), `3` round-trip ping-pong wash bots modeled from CoinGecko `/pools/{pool}/trades` shape).
2. Click **`Full Exit-Liquidity Dossier`** — highlight both SVG charts together (**Paper-vs-Real Exit Curve** + **Hourly OHLCV Trajectory**) and scroll to the **Grounded Source Citations (`12 Verified API/RPC Traces · Zero Hallucination`)** table showing exact endpoints and JSON field paths (`[CG-POOL-*]`, `[CG-INFO-*]`, `[CG-OHLCV-*]`, `[CG-TRADES-*]`, `[SOL-RPC-*]`, `[JUP-EXIT-*]`).
3. Click **`Copy Memo v2 JSON`** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`) to show zero-key on-chain decision anchoring.

**1:25–2:30 — Pre-Trade Price-Check Gate, Solana Actions / Blinks v2, x402 v2 & 5-Tool MCP**
1. Click **`3. Pre-Trade Price Check ($2,500)`** — show CoinGecko Spot USD vs Jupiter Executable USDC quote catching fixture `WASHY`'s `3,846 bps` execution gap (`BLOCK`), then click **`Compare: SOLID ($2,500 SAFE)`** (`21 bps` gap -> `SAFE`), or click **`Live: BONK`** / **`Live: JUP`** / **`Live: SOL`** + **`/price-check`** (live CoinGecko Pro + Jupiter quote gate, typically `SAFE` under healthy market depth).
2. Click **`4. Solana Action / Blink Memo v2`** -> switch between **`Action 1: Risk Audit Proof (/api/actions/attest)`** and **`Action 2: Swap-Gate Proof (/api/actions/price-check)`** -> click **`Build Unsigned Memo v2 Tx`** — show `/actions.json`, the shareable `dial.to` Blink URL (note: unregistered dev domain may show Dialect notice; use the 1-Click Unsigned Tx Builder below), and the live serialized Base64 unsigned Solana Legacy Transaction (`0` private keys).
3. Click **`5. Inspect x402 402 Challenge & 5-Tool MCP`** — show the native Solana USDC `HTTP 402` card (`$0.02 USDC`, `x402scan` 0 errors) and the 5-tool Streamable HTTP MCP config (`analyze_token`, `explain_price_move`, `scan_longtail`, `compare_longtail_tokens`, `check_swap_quote`).

**2:30–2:45 — Close**
> "8 CoinGecko Analyst Pro Onchain endpoints including Megafilter, Pre-Trade Swap Price-Check Gate, 100% cited zero-hallucination telemetry, real unsigned Solana Actions / Blinks v2 transactions, and native Solana USDC x402 + 5-tool MCP."
