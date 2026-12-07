# Submission: Solana Long-Tail Alpha & Risk Sentinel (`v0.4.0`)

**Track:** [AI Agents - Superteam x CoinGecko Long Tail Hackathon](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data)  
**Built:** December 2026 (new project built cleanly within the Dec 1–15 hackathon window; running live on CoinGecko Analyst Pro API)  
**Attribution:** Data by CoinGecko API

---

## Quick-Paste Submission Form (Superteam Earn)

| Form Field | Ready-to-Paste Value |
| :--- | :--- |
| **Project Name** | `Solana Long-Tail Alpha & Risk Sentinel` |
| **Track** | `AI Agents` |
| **One-liner** | `Zero-hallucination Solana due-diligence & "Why Did It Move?" agent powered by 7 CoinGecko Analyst Pro Onchain endpoints, exposing paper-liquidity traps via a 3-tier Jupiter USDC exit curve ($500 / $2,500 / $10,000), wallet-level wash-trade forensics, cited provenance trails, unsigned Solana Memo v2 attestations, and Solana USDC x402 v2 + 4-tool MCP.` |
| **Live Demo URL** | `https://coingecko-longtail-agent.yan8925298.workers.dev` |
| **MCP Endpoint (Streamable HTTP)** | `https://coingecko-longtail-agent.yan8925298.workers.dev/mcp` |
| **GitHub Repository URL** | `https://github.com/xgbtxy/coingecko-longtail-agent` |
| **Demo Video URL** | `https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.3.1/coingecko-longtail-demo.mp4` |
| **x402scan Verified Listing** | `https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319` *(0 errors / 0 warnings)* |
| **Official MCP Registry** | `io.github.xgbtxy/coingecko-longtail-agent` (`v0.4.0`) |
| **Contact** | `xgbtxy@users.noreply.github.com` (`https://github.com/xgbtxy`) |
| **Solana Public Wallet Address (`payTo`)** | `BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3` *(public recipient address only; zero private keys)* |

**Project Description / How CoinGecko & Solana Are Used (copy-paste paragraph):**
> Solana Long-Tail Alpha & Risk Sentinel (`v0.4.0`, Data by CoinGecko API) is an autonomous, 100% read-only due-diligence and **"Why Did It Move?"** attribution agent running live on **CoinGecko Analyst Pro Onchain API (`pro-api.coingecko.com`)**. It fuses **7 CoinGecko Onchain endpoints** (`/networks/solana/new_pools`, `/trending_pools`, `/tokens/{mint}/pools`, `/search/pools`, `/tokens/{mint}/info` for GT Trust Score + honeypot + dev holding %, `/pools/{pool}/ohlcv/hour` for 12h OHLCV volume-surge regimes, and `/pools/{pool}/trades` for wallet-level ping-pong wash-bot forensics) with multi-RPC **Solana Mainnet** SPL `mintAuthority`/`freezeAuthority`/top-holder checks and a **3-tier Jupiter USDC exit-liquidity simulation (`$500 / $2,500 / $10,000`)** that exposes paper-liquidity traps (`maxSafeExitUsd`, `paperVsRealRatio`). To guarantee **zero hallucinations**, every single figure is backed by an auditable `citations[]` ledger (`endpoint + JSON fieldPath + value + UTC timestamp`) and anchored into an unsigned **Solana Memo v2** SHA-256 attestation (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, zero private keys). Available via a zero-CDN interactive terminal (`GET /` with dual inline SVG charts), REST (`/scan`, `/analyze`, `/why-moved`, `/compare`), 4-tool Streamable HTTP MCP (`/mcp`), and a fail-closed Solana USDC **x402 v2** paywall (`/premium/analyze`, `$0.02 USDC`, verified on x402scan).

---

## Why Sentinel `v0.4.0` Hits Every Judging Criterion
1. **100% Data Grounding & Zero Hallucinations (`citations[]`)** — Zero invented LLM numbers: every dossier and `/why-moved` report emits 8–12 structured source citations (`[CG-POOL-*]`, `[CG-INFO-*]`, `[CG-OHLCV-*]`, `[CG-TRADES-*]`, `[SOL-RPC-*]`, `[JUP-EXIT-*]`) tracing every metric to its exact CoinGecko Pro endpoint, JSON field path, and UTC fetch timestamp.
2. **Deep CoinGecko Analyst Pro Utilization (7 Onchain Endpoints)** — Combines discovery (`new_pools`, `trending_pools`, `tokens/{mint}/pools`, `search/pools`) with deep forensic intelligence (`tokens/{mint}/info` GT Trust Score/honeypot/dev holdings, `pools/{pool}/ohlcv/hour` 12h price/volume surge multiple, and `pools/{pool}/trades` wallet-level round-trip wash-bot detection).
3. **Both Flagship Track Use Cases Unified** — Delivers *Token Due-Diligence* (`/analyze`, `/compare`, `/premium/analyze`) AND *"Why Did It Move?"* (`/why-moved`, MCP `explain_price_move`) in one cohesive agent, plus 3-tier real Jupiter USDC exit-depth simulation (`$500 / $2,500 / $10,000`) that catches `7.5x+` paper-liquidity illusions before traders or DAO treasuries get rugged.
4. **Production Engineering & Agentic Monetization** — Live on Cloudflare Workers with CoinGecko Analyst Pro API + 60s edge cache + multi-RPC failover, 62 deterministic tests, x402scan-verified Solana USDC **x402 v2** paywall (`verify` -> `settle` + `PAYMENT-RESPONSE`), and Official MCP Registry listing (`4` read-only annotated tools).

## Quick Verification
```bash
npm install
npm test && npm run typecheck          # 62 deterministic unit + HTTP + MCP + x402 + forensics tests
npm run demo                           # offline CRITICAL dossier (GT intel + OHLCV + 3-tier exit + citations + Memo v2)
npx tsx src/cli.ts why-moved WashTradeFixtureMint11111111111111111111 --offline
npx tsx src/cli.ts compare SoundFixtureMint111111111111111111111111,WashTradeFixtureMint11111111111111111111,RugRiskFixtureMint1111111111111111111111 --offline
```

## Links
- **Live Agent Terminal UI & API (`coingecko-pro` active)**: https://coingecko-longtail-agent.yan8925298.workers.dev
- **x402scan Verified Server**: https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- **Official MCP Registry**: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)
- **LLM Discovery & OpenAPI**: https://coingecko-longtail-agent.yan8925298.workers.dev/llms.txt · https://coingecko-longtail-agent.yan8925298.workers.dev/openapi.json
- **GitHub Repository**: https://github.com/xgbtxy/coingecko-longtail-agent
- **Demo Video**: https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.3.1/coingecko-longtail-demo.mp4
- **License**: MIT
