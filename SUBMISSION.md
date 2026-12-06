# Submission: Solana Long-Tail Alpha & Risk Sentinel

**Track:** [AI Agents - Superteam x CoinGecko Long Tail Hackathon](https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data)
**Built:** December 2026 (new project built cleanly from Dec 1–15 window)
**Attribution:** Data by CoinGecko API

## One-liner
An AI due-diligence agent that tells you whether a long-tail Solana token is actually *exitable*, not just whether its pool looks liquid on paper, and produces a verifiable, wallet-anchorable audit trail.

## Problem
Long-tail tokens routinely show impressive "liquidity" and volume that collapse the moment you try to sell: wash trading, single-sided pools, mintable supply, concentrated holders. Traders need a fast, honest second opinion.

## What it does
1. **Discovery** - `GET /scan` ranks new and trending Solana pools from CoinGecko Onchain by risk-adjusted opportunity.
2. **Risk scoring** - Combines CoinGecko Onchain pool data (liquidity, FDV, volume, buys/sells, unique traders, age) with Solana RPC facts (mint/freeze authority, top-holder concentration) into a 0-100 score, anomaly score, and flagged reasons.
3. **Real exit liquidity** - `src/jupiter.ts` queries the read-only Jupiter quote API to simulate $500 and $2,500 sells into USDC. If slippage exceeds 15% or no route exists, the agent raises `EXIT_SLIPPAGE` / `NO_EXIT_ROUTE`, separating paper liquidity from real exit liquidity. Network failures degrade gracefully and never break analysis.
4. **Verifiable reasoning** - `src/memo.ts` hashes a canonical decision record (SHA-256) and emits an **unsigned Solana Memo v2 instruction** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`). Any user wallet can anchor the audit on-chain; the agent never holds a private key.
5. **Monetization (x402)** - `/premium/analyze` returns an HTTP 402 challenge for Solana USDC; paid calls get the full dossier (other pools, exit simulation, analyst notes, attestation).
6. **Interfaces** - CLI, REST, minimal MCP endpoint (`POST /mcp`), and a zero-dependency dark-mode **Agent Terminal** at `GET /`.

## CoinGecko API usage
CoinGecko Onchain (GeckoTerminal) endpoints: `new_pools`, `trending_pools`, `tokens/{mint}/pools`, `search/pools` for the Solana network. Demo and Pro keys are supported (`COINGECKO_API_KEY`, `COINGECKO_PLAN`). "Data by CoinGecko API" appears in the UI header and footer, every report, and every API response.

## Run it
```
npm install
npm test                 # unit + integration tests, fully offline
npm run demo             # offline CRITICAL dossier incl. exit simulation + attestation
npm run cli -- serve --offline   # open http://localhost:8787/
```
Live mode: set `COINGECKO_API_KEY` (and optionally `SOLANA_RPC_URL`), drop `--offline`.

## Safety & design notes
- Read-only: no keys, no transaction signing, no custody.
- Deterministic offline fixtures make the demo and tests reproducible.
- Heuristic analysis, not financial advice.

## Links
- Live Demo (Agent Terminal UI + `/scan` + `/mcp` + `/.well-known/x402`): https://coingecko-longtail-agent.yan8925298.workers.dev
- x402scan Directory (4/4 resources, Solana USDC v2): https://www.x402scan.com/server/c5162bc1-30f4-453e-b328-d7b69f2c8319
- Official MCP Registry: `io.github.xgbtxy/coingecko-longtail-agent` (`https://registry.modelcontextprotocol.io/v0.1/servers?search=coingecko-longtail-agent`)
- Repo: https://github.com/xgbtxy/coingecko-longtail-agent
- Demo video: _<add link>_ (script in `DEMO_SCRIPT.md`)
- License: MIT
