# Submission: Solana Long-Tail Alpha & Risk Sentinel (`v0.3.2`)

**Track:** [AI Agents - Superteam x CoinGecko Long Tail Hackathon](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data)  
**Built:** December 2026 (new project built cleanly within the Dec 1–15 hackathon window)  
**Attribution:** Data by CoinGecko API

---

## Quick-Paste Submission Form (Superteam Earn)

| Form Field | Ready-to-Paste Value |
| :--- | :--- |
| **Project Name** | `Solana Long-Tail Alpha & Risk Sentinel` |
| **Track** | `AI Agents` |
| **One-liner** | `Autonomous, non-custodial Solana due-diligence agent powered by CoinGecko API that exposes paper-liquidity traps via a 3-tier Jupiter USDC exit curve ($500 / $2,500 / $10,000), ranks tokens side-by-side, anchors decisions with unsigned Solana Memo v2 SHA-256 attestations, and monetizes via Solana USDC x402 v2 & MCP.` |
| **Live Demo URL** | `https://coingecko-longtail-agent.yan8925298.workers.dev` |
| **MCP Endpoint (Streamable HTTP)** | `https://coingecko-longtail-agent.yan8925298.workers.dev/mcp` |
| **GitHub Repository URL** | `https://github.com/xgbtxy/coingecko-longtail-agent` |
| **Demo Video URL** | `https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.3.1/coingecko-longtail-demo.mp4` |
| **x402scan Verified Listing** | `https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319` *(0 errors / 0 warnings)* |
| **Official MCP Registry** | `io.github.xgbtxy/coingecko-longtail-agent` (`v0.3.2`) |
| **Contact** | `xgbtxy@users.noreply.github.com` (`https://github.com/xgbtxy`) |
| **Solana Public Wallet Address (`payTo`)** | `BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3` *(public recipient address only; zero private keys)* |

**Project Description / How CoinGecko & Solana Are Used (copy-paste paragraph):**
> Solana Long-Tail Alpha & Risk Sentinel (`v0.3.2`, Data by CoinGecko API) is an autonomous, 100% read-only due-diligence agent for emerging Solana tokens. It discovers live Solana pools via CoinGecko Onchain API (`/networks/solana/new_pools`, `/trending_pools`, `/tokens/{mint}/pools`, `/search/pools?network=solana`) with 60s Cloudflare Workers edge caching and automatic keyless fallback, cross-checks SPL `mintAuthority`/`freezeAuthority` and top-holder concentration via Solana JSON-RPC, and simulates a 3-tier Jupiter USDC exit curve (`$500 / $2,500 / $10,000`) to expose paper-liquidity traps (`maxSafeExitUsd`, `paperVsRealRatio`). Every dossier outputs a deterministic SHA-256 unsigned Solana Memo v2 attestation (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, zero private keys) and is accessible via a zero-CDN interactive terminal (`GET /`), REST API (`/scan`, `/analyze`, `/compare`), Streamable HTTP MCP (`/mcp`, Official MCP Registry `v0.3.2`), and a fail-closed Solana USDC **x402 v2** paywall (`/premium/analyze`, `$0.02 USDC` on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, verified on x402scan).

### Optional: Activate Claimed CoinGecko Hackathon Analyst API Key (1 Command)
After claiming the free hackathon CoinGecko Analyst API key via the Superteam x CoinGecko Tally form, bind it to Cloudflare Workers without committing any key to Git:

```bash
npx wrangler secret put COINGECKO_API_KEY
# Analyst keys use pro-api.coingecko.com; redeploy with COINGECKO_PLAN=pro (keep "demo" if using a Demo key):
npx wrangler deploy --var COINGECKO_PLAN:pro
```

---

## One-Liner
An autonomous, non-custodial Solana due-diligence agent that exposes **paper-liquidity traps** via a **3-tier Jupiter USDC exit curve (`$500 / $2,500 / $10,000`)**, ranks tokens side-by-side, anchors decisions with **unsigned Solana Memo v2 attestations**, and monetizes via **Solana USDC x402 v2** & **MCP**.

## The Long-Tail Problem
Thousands of long-tail Solana tokens display healthy "paper liquidity" and millions in 24h volume that evaporate the instant a trader or AI agent tries to sell: wash-traded volume, thin single-sided bins, active mint/freeze authorities, and insider-concentrated supply. Looking at TVL or 24h volume alone gets humans and trading agents rugged.

## What Sentinel `v0.3.2` Delivers
1. **CoinGecko Onchain Discovery (`GET /scan`)** — Pulls `new_pools`, `trending_pools`, `tokens/{mint}/pools`, and `search/pools` on Solana to surface emerging long-tail opportunities ranked by risk-adjusted score.
2. **Deterministic Structural + Wash-Trade Scoring (`src/risk.ts`)** — Fuses CoinGecko market telemetry (liquidity/FDV ratio, volume/liquidity turnover, trades-per-unique-trader, buy/sell skew, pool age) with Solana JSON-RPC mint inspection (`mintAuthority`, `freezeAuthority`, top-1 / top-10 holder concentration).
3. **3-Tier Real Exit-Liquidity Curve (`src/jupiter.ts`)** — Simulates `$500`, `$2,500`, and `$10,000` sells into USDC via the read-only Jupiter quote API, computing `maxSafeExitUsd` (largest tier with `<= 15%` slippage) and `paperVsRealRatio` (e.g., catching a `$60,000` paper pool backed by only `$8,000` real depth = `7.5x` paper illusion).
4. **Multi-Pool Horizontal Comparison Matrix (`GET /compare` & MCP `compare_longtail_tokens`)** — Compares 2–5 tokens side-by-side by composite safety and executable USDC depth, outputting `recommendedPick` (with an automatic `NO SAFE PICK` guard when all candidates are dangerous) and `highestRiskWarning`.
5. **Zero-Key Verifiable Reasoning (`src/memo.ts`)** — Hashes every canonical audit decision (SHA-256) into an **unsigned Solana Memo v2 instruction** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, `keys: []`). Any user or agent wallet can anchor the audit trail on-chain while Sentinel holds **zero private keys**.
6. **Agentic Monetization & Ecosystem Distribution** —
   - **x402 v2 Solana USDC Paywall (`/premium/analyze`)**: Verified on **x402scan** (`0 errors / 0 warnings`), completing full fail-closed facilitator `/verify` -> `/settle` with Base64 `PAYMENT-RESPONSE` settlement receipts without accounts or API keys.
   - **Streamable HTTP MCP (`/mcp`) + `/llms.txt`**: Published on the **Official MCP Registry** (`io.github.xgbtxy/coingecko-longtail-agent` `v0.3.2`) with full MCP JSON-RPC 2.0 compliance (`notifications/initialized` 202, `ping`, `resources/list`, `prompts/list`, `-32700` parse error) and 3 annotated read-only tools (`scan_longtail`, `analyze_token`, `compare_longtail_tokens`) exposing honest `dataSource` & `fallbackNotice` provenance.
   - **Zero-CDN Interactive Agent Terminal (`GET /`)**: Dark-mode terminal with one-click judge demos, pure inline **SVG Paper Liquidity vs. Real Exit Slippage bar chart**, multi-select pool comparison, and copyable Memo v2 & Claude/Cursor MCP snippets.

## CoinGecko API Usage & Attribution
Uses CoinGecko Onchain (`new_pools`, `trending_pools`, `tokens/{mint}/pools`, `search/pools` on `solana`) as Priority #1 with Demo & Pro key support (`COINGECKO_API_KEY`, `COINGECKO_PLAN`), 60s Cloudflare Workers `caches.default` edge caching, automatic keyless GeckoTerminal v2 + real-time DexScreener Solana fallback on upstream `429`/`401`/`5xx` (honestly tagged via `dataSource` & `fallbackNotice`), and deterministic offline fixtures (`?demo=1` / `--offline`). **`Data by CoinGecko API`** is prominently displayed in the UI header/footer, visual cards, Markdown reports, `/llms.txt`, OpenAPI spec, and every JSON/MCP response.

## Quick Verification
```bash
npm install
npm test && npm run typecheck          # full offline unit + HTTP + MCP + x402 suite
npm run demo                           # offline CRITICAL dossier (3-tier exit + Memo v2)
npx tsx src/cli.ts compare SoundFixtureMint111111111111111111111111,WashTradeFixtureMint11111111111111111111,RugRiskFixtureMint1111111111111111111111 --offline
npm run cli -- serve --offline         # open http://localhost:8787/
```

## Links
- **Live Agent Terminal UI & API**: https://coingecko-longtail-agent.yan8925298.workers.dev
- **x402scan Verified Server**: https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- **Official MCP Registry**: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)
- **LLM Discovery & OpenAPI**: https://coingecko-longtail-agent.yan8925298.workers.dev/llms.txt · https://coingecko-longtail-agent.yan8925298.workers.dev/openapi.json
- **GitHub Repository**: https://github.com/xgbtxy/coingecko-longtail-agent
- **Demo Video**: https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.3.1/coingecko-longtail-demo.mp4 (21s interactive terminal walkthrough; full script in `DEMO_SCRIPT.md`)
- **License**: MIT
