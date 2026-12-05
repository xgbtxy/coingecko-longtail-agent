# DEMO_SCRIPT (90s pitch - Superteam Earn video)

**0:00-0:10 Hook.** "Thousands of Solana tokens launch daily. Most are rugs. Our agent tells you which in seconds - Data by CoinGecko API."

**0:10-0:30 Scan.** Terminal: `npx tsx src/cli.ts scan --offline` (or live with a Demo key). Show the ranked list: opportunity vs risk, powered by CoinGecko Onchain new/trending Solana pools.

**0:30-0:55 Deep dive.** `npm run demo` -> dossier for the RUGGY fixture: CRITICAL, flags: 5h-old pool, $3k liquidity, active mint + freeze authority (read from Solana RPC), top holder 60%, +950% parabolic move. Point out "Data by CoinGecko API" footer.

**0:55-1:15 Agent + x402.** `npx tsx src/cli.ts serve --offline` with `X402_DEV_MODE=1 X402_PAY_TO=<public addr>`. `curl /premium/analyze?q=...` -> HTTP 402 with Solana USDC requirements; resend with `X-PAYMENT` -> premium dossier. Show `/mcp` `tools/list` so other agents can call it.

**1:15-1:30 Close.** "Deterministic, tested (21 tests), zero heavy deps, Solana-native, monetizable per call with USDC. Long-tail intelligence for the agent economy."
