# DEMO_SCRIPT (120s Judge Walkthrough — Superteam x CoinGecko Long Tail Hackathon)

**0:00–0:15 — Hook & Attribution**
Open `https://coingecko-longtail-agent.yan8925298.workers.dev`. Point out the **`Data by CoinGecko API`** badge and **`0 Keys · Non-Custodial`** pill:
> "Long-tail Solana pools often show `$60K+` paper liquidity that collapses the moment you sell. Solana Long-Tail Sentinel `v0.3.2` fuses CoinGecko Onchain telemetry, Solana RPC authority checks, and a 3-tier Jupiter USDC exit curve to separate real alpha from paper traps."

**0:15–0:45 — Live Scan & Multi-Pool Compare (`GET /scan` -> `Compare Selected`)**
1. Click **`Scan Live Solana Pools`** — show live CoinGecko Onchain emerging/trending Solana pools ranked by opportunity vs. structural risk.
2. Check 3 pools in the table (or click **`Select Top 3`** -> **`Compare Selected`**), then also click **`Demo: RUGGY vs SOLID Compare`** to showcase deterministic archetypes side-by-side:
   - **`SOLID / SOL` (`#1 SAFE LEADER`)**: `LOW` risk (`0/100`), `maxSafeExitUsd = $10,000`, `1.00x` paper/real depth.
   - **`WASHY / SOL` (`#2`)**: `$60K` paper liquidity vs. `$8K` real depth (`7.50x` paper trap!), safe only at `$500` (`38.5%` slippage at `$2.5K`, `71.4%` at `$10K`).
   - **`RUGGY / SOL` (`#3 TRAP ALERT`)**: `CRITICAL` (`100/100`), `maxSafeExitUsd = $0`, active mint & freeze authorities.

**0:45–1:20 — Visual Deep Dive: SVG Slippage Curve & Unsigned Memo v2**
Click **`Fixture: WASHY`** (or **`Deep Dive`** on `WASHY / SOL`):
1. Highlight the **pure inline SVG chart**: `$60K Paper Liq` vs. `$8K Real Depth` (`7.5x TRAP`) alongside the `$500 / $2.5K / $10K` Jupiter sell bars crossing the `15%` safe threshold.
2. Show the **Red Flags Evidence** badges (`WASH_VOLUME`, `EXIT_SLIPPAGE`, `FREEZE_AUTH`).
3. Click **`Copy Memo v2 JSON`** on the **Unsigned Solana Memo v2 Attestation** card (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`) — any wallet can anchor the SHA-256 decision digest on-chain without Sentinel ever holding a private key.
4. Toggle **`Raw JSON + Markdown`** to show the clean machine + human output.

**1:20–1:50 — Native Solana USDC `x402 v2` & MCP Integration**
1. Click **`Inspect x402 402 Challenge`** — show the live `HTTP 402` card (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, `$0.02 USDC`, base64 `PAYMENT-REQUIRED` header, verified on `x402scan`).
2. Click **`Copy MCP Config`** and briefly open `/llms.txt` — any Claude, Cursor, or autonomous agent connects to `/mcp` (`scan_longtail`, `analyze_token`, `compare_longtail_tokens`), listed on the Official MCP Registry (`v0.3.2`).

**1:50–2:00 — Close**
> "Zero private keys, zero runtime dependencies, 100% deterministic offline test suite, native Solana USDC x402 monetization, and powered by CoinGecko API."
