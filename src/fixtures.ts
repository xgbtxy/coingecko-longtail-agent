import type { FetchFn } from "./coingecko.js";

const pad = (s: string) => (s + "1".repeat(40)).slice(0, 40);
export const FIXTURE_MINTS = {
  solid: pad("SoundFixtureMint"),
  rug: pad("RugRiskFixtureMint"),
  wash: pad("WashTradeFixtureMint"),
};
/** Offline Jupiter fixture table (spot price + real executable depth). Wash mint: paper liquidity far thinner than reported. */
export const JUPITER_FIXTURE_TABLE: Record<string, { priceUsd: number; liquidityUsd: number }> = {
  [FIXTURE_MINTS.solid]: { priceUsd: 0.42, liquidityUsd: 2_400_000 },
  [FIXTURE_MINTS.rug]: { priceUsd: 0.00002, liquidityUsd: 3_200 },
  [FIXTURE_MINTS.wash]: { priceUsd: 0.013, liquidityUsd: 8_000 },
};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function poolItem(mint: string, name: string, a: Record<string, unknown>) {
  return {
    id: `solana_${pad("Pool" + name)}`, type: "pool",
    attributes: { address: pad("Pool" + name), name, ...a },
    relationships: { base_token: { data: { id: `solana_${mint}`, type: "token" } } },
  };
}
const POOLS = [
  poolItem(FIXTURE_MINTS.solid, "SOLID / SOL", {
    base_token_price_usd: "0.42", fdv_usd: "42000000", market_cap_usd: "30000000", reserve_in_usd: "2400000",
    pool_created_at: hoursAgo(24 * 90), volume_usd: { h24: "1500000" },
    transactions: { h24: { buys: 4200, sells: 3900, buyers: 1900, sellers: 1800 } },
    price_change_percentage: { h1: "0.4", h24: "3.1" },
  }),
  poolItem(FIXTURE_MINTS.rug, "RUGGY / SOL", {
    base_token_price_usd: "0.00002", fdv_usd: "9000000", market_cap_usd: null, reserve_in_usd: "3200",
    pool_created_at: hoursAgo(5), volume_usd: { h24: "41000" },
    transactions: { h24: { buys: 640, sells: 22, buyers: 120, sellers: 15 } },
    price_change_percentage: { h1: "80", h24: "950" },
  }),
  poolItem(FIXTURE_MINTS.wash, "WASHY / SOL", {
    base_token_price_usd: "0.013", fdv_usd: "13000000", market_cap_usd: "2000000", reserve_in_usd: "60000",
    pool_created_at: hoursAgo(24 * 3), volume_usd: { h24: "2800000" },
    transactions: { h24: { buys: 9000, sells: 8800, buyers: 150, sellers: 140 } },
    price_change_percentage: { h1: "5", h24: "120" },
  }),
];
const MINT_DATA: Record<string, { supply: string; mintAuthority: string | null; freezeAuthority: string | null; top: number[] }> = {
  [FIXTURE_MINTS.solid]: { supply: "100000000000000", mintAuthority: null, freezeAuthority: null, top: [8e12, 6e12, 5e12, 4e12, 3e12, 2e12, 2e12, 1e12, 1e12, 1e12] },
  [FIXTURE_MINTS.rug]: { supply: "1000000000000000", mintAuthority: pad("AuthorityKey"), freezeAuthority: pad("FreezeKey"), top: [6e14, 1e14, 5e13, 3e13, 2e13, 1e13, 1e13, 1e13, 1e13, 1e13] },
  [FIXTURE_MINTS.wash]: { supply: "1000000000000000", mintAuthority: null, freezeAuthority: pad("FreezeKey"), top: [2e14, 1.5e14, 1e14, 8e13, 5e13, 4e13, 3e13, 2e13, 1e13, 1e13] },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Deterministic offline fetch: emulates CoinGecko Onchain + Solana JSON-RPC (no network). */
export const fixtureFetch: FetchFn = async (input, init) => {
  const url = String(input);
  if (init?.method === "POST") {
    const req = JSON.parse(String(init.body));
    const mint: string = req.params?.[0];
    const d = MINT_DATA[mint];
    if (req.method === "getAccountInfo") {
      if (!d) return json({ jsonrpc: "2.0", id: 1, result: { value: null } });
      return json({ jsonrpc: "2.0", id: 1, result: { value: { data: { parsed: { type: "mint", info: { decimals: 6, supply: d.supply, mintAuthority: d.mintAuthority, freezeAuthority: d.freezeAuthority } } } } } });
    }
    if (req.method === "getTokenLargestAccounts") {
      return json({ jsonrpc: "2.0", id: 1, result: { value: (d?.top ?? []).map((n, i) => ({ address: pad("Holder" + i), amount: String(n) })) } });
    }
    return json({ jsonrpc: "2.0", id: 1, error: { message: "unsupported" } });
  }
  const m = url.match(/tokens\/([^/]+)\/pools/);
  if (m) return json({ data: POOLS.filter((p) => p.relationships.base_token.data.id === `solana_${m[1]}`) });
  const q = url.match(/search\/pools\?query=([^&]*)/);
  if (q) {
    const term = decodeURIComponent(q[1]).toLowerCase();
    return json({ data: POOLS.filter((p) => p.attributes.name.toLowerCase().includes(term)) });
  }
  if (url.includes("/new_pools") || url.includes("/trending_pools")) return json({ data: POOLS });
  return json({ error: "not found" }, 404);
};

