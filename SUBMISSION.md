# Submission: Solana Long-Tail Alpha & Risk Sentinel (`v0.5.1`)

**Track:** [AI Agents - Superteam x CoinGecko Long Tail Hackathon](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data)  
**Built:** December 2026 (new project built cleanly within the Dec 1–15 hackathon window; running live on CoinGecko Analyst Pro API)  
**Attribution:** Data by CoinGecko API

---

## Quick-Paste Submission Form (Superteam Earn)

| Form Field | Ready-to-Paste Value |
| :--- | :--- |
| **Project Name** | `Solana Long-Tail Alpha & Risk Sentinel` |
| **Track** | `AI Agents` |
| **One-liner** | `Zero-hallucination Solana due-diligence, "Why Did It Move?", Pre-Trade Price-Check Gate & Solana Actions/Blinks v2 agent powered by 8 CoinGecko Analyst Pro Onchain endpoints (incl. Megafilter), 3-tier Jupiter USDC exit curves, cited provenance trails, unsigned Memo v2 transactions, and Solana USDC x402 v2 + 5-tool MCP.` |
| **Live Demo URL** | `https://coingecko-longtail-agent.yan8925298.workers.dev` |
| **MCP Endpoint (Streamable HTTP)** | `https://coingecko-longtail-agent.yan8925298.workers.dev/mcp` |
| **GitHub Repository URL** | `https://github.com/xgbtxy/coingecko-longtail-agent` |
| **Demo Video URL** | `https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.5.0/coingecko-longtail-demo-v0.5.0.mp4` |
| **x402scan Verified Listing** | `https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319` *(0 errors / 0 warnings)* |
| **Official MCP Registry** | `io.github.xgbtxy/coingecko-longtail-agent` (`v0.5.0`) |
| **Contact** | `xgbtxy@users.noreply.github.com` (`https://github.com/xgbtxy`) |
| **Solana Public Wallet Address (`payTo`)** | `BZzBzvG71psSKW9GHovEQvdhoF6hRNVJe6yWEyjYP1k3` *(public recipient address only; zero private keys)* |

**Project Description / How CoinGecko & Solana Are Used (copy-paste paragraph):**
> Solana Long-Tail Alpha & Risk Sentinel (`v0.5.1`, Data by CoinGecko API) is an autonomous, 100% read-only due-diligence, **"Why Did It Move?"** attribution, **Pre-Trade Swap Price-Check Gate**, and **Solana Actions / Blinks v2** agent running live on **CoinGecko Analyst Pro Onchain API (`pro-api.coingecko.com`)**. It fuses **8 CoinGecko Onchain endpoints** (Analyst Pro exclusive `/onchain/pools/megafilter`, `/networks/solana/new_pools`, `/trending_pools`, `/tokens/{mint}/pools`, `/search/pools`, `/tokens/{mint}/info` for GT Trust Score + honeypot + dev holding %, `/pools/{pool}/ohlcv/hour` for 12h OHLCV volume-surge regimes, and `/pools/{pool}/trades` for wallet-level ping-pong wash-bot forensics) with multi-RPC **Solana Mainnet** SPL `mintAuthority`/`freezeAuthority`/top-holder checks, a **Pre-Trade Swap Price-Check Gate** (`/price-check` & MCP `check_swap_quote` comparing CoinGecko Spot USD vs Jupiter Executable Quote in bps with `SAFE / WARN / BLOCK` verdicts), and a **3-tier Jupiter USDC exit-liquidity simulation (`$500 / $2,500 / $10,000`)**. Every figure is backed by an auditable `citations[]` ledger and can be anchored on-chain via spec-compliant **Solana Actions / Blinks v2** (`/actions.json`, `GET/POST /api/actions/attest` & `GET/POST /api/actions/price-check` serializing unsigned Base64 Solana Legacy Memo v2 transactions with zero server private keys), alongside a 5-tool Streamable HTTP MCP (`/mcp`) and Solana USDC **x402 v2** paywall (`/premium/analyze`).

---

## Why Sentinel `v0.5.1` Hits Every Judging Criterion
1. **100% Data Grounding & Zero Hallucinations (`citations[]`)** — Zero invented LLM numbers: every dossier, `/why-moved`, and `/price-check` report emits structured source citations (`[CG-POOL-*]`, `[CG-INFO-*]`, `[CG-OHLCV-*]`, `[CG-TRADES-*]`, `[SOL-RPC-*]`, `[JUP-EXIT-*]`, `[JUP-QUOTE-*]`) tracing every metric to its exact CoinGecko Pro endpoint, JSON field path, and UTC fetch timestamp.
2. **Deep CoinGecko Analyst Pro Utilization (8 Onchain Endpoints incl. Exclusive `megafilter`)** — Combines Analyst Pro `/onchain/pools/megafilter` multi-criteria Solana discovery + standard pool feeds with deep forensic intelligence (`tokens/{mint}/info` GT Trust Score/honeypot/dev holdings, `pools/{pool}/ohlcv/hour` 12h price/volume surge multiple, and `pools/{pool}/trades` wallet-level round-trip wash-bot detection).
3. **Every Flagship Track Use Case Unified** — Delivers *Token Due-Diligence* (`/analyze`, `/compare`), *"Why Did It Move?"* (`/why-moved`), AND *Pre-Trade Swap Price-Check Gate* (`/price-check`, MCP `check_swap_quote`) in one cohesive agent, catching `7.5x+` paper-liquidity illusions (`>500 bps` execution gaps -> `BLOCK`) before autonomous agents get rugged.
4. **Native Solana Actions / Blinks v2 + x402 v2 + 5-Tool MCP** — Serves spec-compliant Solana Actions (`GET /actions.json`, `GET/POST /api/actions/attest` & `GET/POST /api/actions/price-check`, `X-Action-Version: 2.1.3`) building real unsigned serialized Solana Legacy Memo v2 transactions (`zero` private keys), plus x402scan-verified Solana USDC **x402 v2** fail-closed settlement and `5` annotated MCP tools.

## Quick Verification
```bash
npm install
npm test && npm run typecheck          # 76 deterministic unit + HTTP + MCP + x402 + Actions/Blinks + forensics tests
npm run test:live                      # live smoke test against CoinGecko Onchain + Solana Mainnet RPC + Jupiter + Cloudflare Worker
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
- **Demo Video**: https://github.com/xgbtxy/coingecko-longtail-agent/releases/download/v0.5.0/coingecko-longtail-demo-v0.5.0.mp4
- **License**: MIT
