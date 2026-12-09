import { CoinGeckoClient } from "./coingecko.js";
import { DEFAULT_SOLANA_RPC_ENDPOINTS, SolanaRpc } from "./solana.js";
import { JupiterClient, jupiterFixtureFetch } from "./jupiter.js";
import { Sentinel } from "./agent.js";
import { fixtureFetch, JUPITER_FIXTURE_TABLE } from "./fixtures.js";
import { handleWeb } from "./app.js";
import { normalizePriceUsdc } from "./x402.js";

export interface WorkerEnv {
  COINGECKO_API_KEY?: string;
  COINGECKO_PLAN?: string;
  SOLANA_RPC_URL?: string;
  JUPITER_QUOTE_URL?: string;
  X402_PAY_TO?: string;
  X402_PRICE_USDC?: string;
  X402_FACILITATOR_URL?: string;
  X402_DEV_MODE?: string;
  OFFLINE?: string;
}

let demoCache: Sentinel | undefined;
const liveCache = new Map<string, Sentinel>();

export function getSentinels(env: WorkerEnv): { demoSentinel: Sentinel; liveSentinel: Sentinel } {
  const demoSentinel = (demoCache ??= new Sentinel({
    cg: new CoinGeckoClient({ fetchFn: fixtureFetch, defaultDataSource: "offline-fixture", dexFallback: false }),
    rpc: new SolanaRpc(undefined, fixtureFetch),
    jupiter: new JupiterClient({ fetchFn: jupiterFixtureFetch(JUPITER_FIXTURE_TABLE) }),
  }));
  if (env.OFFLINE === "1") return { demoSentinel, liveSentinel: demoSentinel };
  const sig = JSON.stringify([env.COINGECKO_API_KEY ?? "", env.COINGECKO_PLAN ?? "", env.SOLANA_RPC_URL ?? "", env.JUPITER_QUOTE_URL ?? ""]);
  let liveSentinel = liveCache.get(sig);
  if (!liveSentinel) {
    liveSentinel = new Sentinel({
      cg: new CoinGeckoClient({
        apiKey: env.COINGECKO_API_KEY || undefined,
        plan: env.COINGECKO_PLAN === "pro" ? "pro" : "demo",
        cacheTtlMs: 60_000,
        edgeCache: true,
        dexFallback: true,
      }),
      rpc: new SolanaRpc(
        env.SOLANA_RPC_URL
          ? [env.SOLANA_RPC_URL, ...DEFAULT_SOLANA_RPC_ENDPOINTS]
          : DEFAULT_SOLANA_RPC_ENDPOINTS,
      ),
      jupiter: new JupiterClient({ baseUrl: env.JUPITER_QUOTE_URL || undefined }),
    });
    if (liveCache.size >= 8) {
      const oldest = liveCache.keys().next().value;
      if (oldest !== undefined) liveCache.delete(oldest);
    }
    liveCache.set(sig, liveSentinel);
  }
  return { demoSentinel, liveSentinel };
}

export default {
  fetch(request: Request, env: WorkerEnv) {
    const { demoSentinel, liveSentinel } = getSentinels(env);
    let isLocalHost = false;
    try {
      isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(request.url).hostname);
    } catch {
      isLocalHost = false;
    }
    return handleWeb(request, {
      sentinel: liveSentinel,
      demoSentinel,
      x402: {
        payTo: (env.X402_PAY_TO ?? "").trim(),
        priceUsdc: normalizePriceUsdc(env.X402_PRICE_USDC),
        facilitatorUrl: env.X402_FACILITATOR_URL?.trim() || undefined,
        devMode: isLocalHost && env.X402_DEV_MODE === "1",
      },
    });
  },
};
