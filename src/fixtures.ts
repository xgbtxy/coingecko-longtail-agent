import type { FetchFn } from "./coingecko.js";
import { encodeBase58 } from "./solana-tx.js";

/** Deterministic 32-byte Base58 recent blockhash for offline Actions/Blinks v2 tests and ?demo=1. */
export const FIXTURE_BLOCKHASH = encodeBase58(
  Uint8Array.from({ length: 32 }, (_, i) => i + 1),
);

const pad = (s: string) => (s + "1".repeat(40)).slice(0, 40);
export const FIXTURE_MINTS = {
  solid: pad("SoundFixtureMint"),
  rug: pad("RugRiskFixtureMint"),
  wash: pad("WashTradeFixtureMint"),
};
export const FIXTURE_POOLS = {
  solid: pad("PoolSOLID / SOL"),
  rug: pad("PoolRUGGY / SOL"),
  wash: pad("PoolWASHY / SOL"),
};
/** Offline Jupiter fixture table (spot price + real executable depth). Wash mint: paper liquidity far thinner than reported. */
export const JUPITER_FIXTURE_TABLE: Record<string, { priceUsd: number; liquidityUsd: number }> = {
  [FIXTURE_MINTS.solid]: { priceUsd: 0.42, liquidityUsd: 2_400_000 },
  [FIXTURE_MINTS.rug]: { priceUsd: 0.00002, liquidityUsd: 3_200 },
  [FIXTURE_MINTS.wash]: { priceUsd: 0.013, liquidityUsd: 8_000 },
};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function poolItem(mint: string, name: string, a: Record<string, unknown>): {
  id: string;
  type: string;
  attributes: Record<string, unknown> & { address: string; name: string };
  relationships: { base_token: { data: { id: string; type: string } } };
} {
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

const TOKEN_INFO: Record<string, Record<string, unknown>> = {
  [FIXTURE_MINTS.solid]: {
    address: FIXTURE_MINTS.solid,
    name: "Solid Protocol",
    symbol: "SOLID",
    coingecko_coin_id: "solid-protocol",
    gt_score: 86.4,
    gt_verified: true,
    is_honeypot: "no",
    developer_address: null,
    developer_holding_percentage: "0.0",
    holders: { count: 14820, distribution_percentage: { top_10: "33.0", rest: "67.0" } },
    websites: ["https://solid.example"],
    twitter_handle: "solid_protocol",
    telegram_handle: "solid_community",
    discord_url: null,
    categories: ["DeFi", "Solana Ecosystem"],
    launchpad_details: null,
  },
  [FIXTURE_MINTS.rug]: {
    address: FIXTURE_MINTS.rug,
    name: "Ruggy Inu",
    symbol: "RUGGY",
    coingecko_coin_id: null,
    gt_score: 18.5,
    gt_verified: false,
    is_honeypot: "yes",
    developer_address: pad("DevRugWallet"),
    developer_holding_percentage: "42.5",
    holders: { count: 142, distribution_percentage: { top_10: "87.0", rest: "13.0" } },
    websites: [],
    twitter_handle: null,
    telegram_handle: null,
    discord_url: null,
    categories: ["Meme"],
    launchpad_details: { graduation_percentage: 34.0, completed: false, migrated_destination_pool_address: null },
  },
  [FIXTURE_MINTS.wash]: {
    address: FIXTURE_MINTS.wash,
    name: "Washy Bot Token",
    symbol: "WASHY",
    coingecko_coin_id: null,
    gt_score: 48.2,
    gt_verified: false,
    is_honeypot: "unknown",
    developer_address: pad("DevWashWallet"),
    developer_holding_percentage: "2.1",
    holders: { count: 310, distribution_percentage: { top_10: "65.0", rest: "35.0" } },
    websites: ["https://washy.example"],
    twitter_handle: "washy_sol",
    telegram_handle: null,
    discord_url: null,
    categories: ["Meme"],
    launchpad_details: { graduation_percentage: 100.0, completed: true, migrated_destination_pool_address: FIXTURE_POOLS.wash },
  },
};

function makeCandles(basePrice: number, vols: number[], multipliers: number[]): number[][] {
  const baseTs = Math.floor(Date.now() / 3_600_000) * 3600 - vols.length * 3600;
  return vols.map((v, i) => {
    const prevM = i === 0 ? multipliers[0] * 0.98 : multipliers[i - 1];
    const curM = multipliers[i];
    const open = Number((basePrice * prevM).toPrecision(6));
    const close = Number((basePrice * curM).toPrecision(6));
    const high = Number((Math.max(open, close) * 1.03).toPrecision(6));
    const low = Number((Math.min(open, close) * 0.97).toPrecision(6));
    return [baseTs + (i + 1) * 3600, open, high, low, close, v];
  });
}

const POOL_OHLCV: Record<string, number[][]> = {
  [FIXTURE_POOLS.solid]: makeCandles(0.408, [55000, 62000, 58000, 61000, 64000, 59000, 67000, 71000], [1.0, 1.005, 1.008, 1.012, 1.018, 1.021, 1.025, 1.03]),
  [FIXTURE_POOLS.rug]: makeCandles(0.000002, [800, 950, 1100, 1400, 2200, 4800, 9600, 19800], [1.0, 1.3, 1.8, 2.7, 4.1, 6.2, 8.4, 10.0]),
  [FIXTURE_POOLS.wash]: makeCandles(0.006, [38000, 42000, 41000, 45000, 48000, 310000, 295000, 270000], [1.0, 1.04, 1.02, 1.08, 1.12, 1.85, 2.05, 2.16]),
};

function tradeRow(i: number, wallet: string, kind: "buy" | "sell", volUsd: number, anomalous = false) {
  return {
    id: `solana_tx_${i}`,
    type: "trade",
    attributes: {
      block_number: 478600000 + i,
      block_timestamp: hoursAgo(0.1 * i),
      tx_hash: pad(`TxHash${i}${kind}`),
      tx_from_address: wallet,
      kind,
      volume_in_usd: String(volUsd),
      is_anomalous: anomalous,
    },
  };
}

const POOL_TRADES: Record<string, unknown[]> = {
  [FIXTURE_POOLS.solid]: [
    tradeRow(1, pad("TraderA"), "buy", 4200),
    tradeRow(2, pad("TraderB"), "sell", 3100),
    tradeRow(3, pad("TraderC"), "buy", 2800),
    tradeRow(4, pad("TraderD"), "buy", 3600),
    tradeRow(5, pad("TraderE"), "sell", 2900),
    tradeRow(6, pad("TraderF"), "buy", 3400),
  ],
  [FIXTURE_POOLS.rug]: [
    tradeRow(1, pad("InsiderSniper1"), "buy", 14000, true),
    tradeRow(2, pad("InsiderSniper1"), "buy", 9500, true),
    tradeRow(3, pad("RetailBuyer1"), "buy", 450),
    tradeRow(4, pad("RetailBuyer2"), "buy", 320),
    tradeRow(5, pad("RetailBuyer3"), "buy", 280),
    tradeRow(6, pad("InsiderSniper1"), "sell", 1800, true),
  ],
  [FIXTURE_POOLS.wash]: [
    tradeRow(1, pad("WashBotAlpha"), "buy", 16000, true),
    tradeRow(2, pad("WashBotAlpha"), "sell", 15900, true),
    tradeRow(3, pad("WashBotBeta"), "buy", 19500, true),
    tradeRow(4, pad("WashBotBeta"), "sell", 19400, true),
    tradeRow(5, pad("WashBotGamma"), "buy", 12000, false),
    tradeRow(6, pad("WashBotGamma"), "sell", 11800, false),
    tradeRow(7, pad("RetailObserver"), "buy", 1400, false),
  ],
};

const MINT_DATA: Record<string, { supply: string; mintAuthority: string | null; freezeAuthority: string | null; top: number[] }> = {
  [FIXTURE_MINTS.solid]: { supply: "100000000000000", mintAuthority: null, freezeAuthority: null, top: [8e12, 6e12, 5e12, 4e12, 3e12, 2e12, 2e12, 1e12, 1e12, 1e12] },
  [FIXTURE_MINTS.rug]: { supply: "1000000000000000", mintAuthority: pad("AuthorityKey"), freezeAuthority: pad("FreezeKey"), top: [6e14, 1e14, 5e13, 3e13, 2e13, 1e13, 1e13, 1e13, 1e13, 1e13] },
  [FIXTURE_MINTS.wash]: { supply: "1000000000000000", mintAuthority: null, freezeAuthority: pad("FreezeKey"), top: [2e14, 1.5e14, 1e14, 8e13, 5e13, 4e13, 3e13, 2e13, 1e13, 1e13] },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Deterministic offline fetch: emulates CoinGecko Onchain (pools, info, ohlcv, trades) + Solana JSON-RPC (no network). */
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
    if (req.method === "getLatestBlockhash") {
      return json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 312000000 },
          value: { blockhash: FIXTURE_BLOCKHASH, lastValidBlockHeight: 298000000 },
        },
      });
    }
    return json({ jsonrpc: "2.0", id: 1, error: { message: "unsupported" } });
  }
  if (url.includes("/pools/megafilter")) {
    const u = new URL(url, "https://pro-api.coingecko.com");
    const minRes = Number(u.searchParams.get("reserve_in_usd_min") ?? 0);
    const minVol = Number(u.searchParams.get("h24_volume_usd_min") ?? 0);
    const sort = u.searchParams.get("sort") ?? "h6_trending";
    let rows = POOLS.filter((p) => {
      const liq = Number(p.attributes.reserve_in_usd ?? 0);
      const vol = Number((p.attributes.volume_usd as { h24?: string } | undefined)?.h24 ?? 0);
      if (Number.isFinite(minRes) && minRes > 0 && liq < minRes) return false;
      if (Number.isFinite(minVol) && minVol > 0 && vol < minVol) return false;
      return true;
    });
    if (sort === "h24_volume_usd_desc") {
      rows = [...rows].sort(
        (a, b) =>
          Number((b.attributes.volume_usd as { h24?: string })?.h24 ?? 0)
          - Number((a.attributes.volume_usd as { h24?: string })?.h24 ?? 0),
      );
    }
    return json({ data: rows });
  }
  const infoMatch = url.match(/tokens\/([^/?]+)\/info/);
  if (infoMatch) {
    const mint = decodeURIComponent(infoMatch[1]);
    const info = TOKEN_INFO[mint];
    return info ? json({ data: { id: `solana_${mint}`, type: "token", attributes: info } }) : json({ error: "not found" }, 404);
  }
  const ohlcvMatch = url.match(/pools\/([^/?]+)\/ohlcv\/hour/);
  if (ohlcvMatch) {
    const poolAddr = decodeURIComponent(ohlcvMatch[1]);
    const list = POOL_OHLCV[poolAddr];
    return list ? json({ data: { id: poolAddr, type: "ohlcv", attributes: { ohlcv_list: list } } }) : json({ error: "not found" }, 404);
  }
  const tradesMatch = url.match(/pools\/([^/?]+)\/trades/);
  if (tradesMatch) {
    const poolAddr = decodeURIComponent(tradesMatch[1]);
    const list = POOL_TRADES[poolAddr];
    return list ? json({ data: list }) : json({ error: "not found" }, 404);
  }
  const m = url.match(/tokens\/([^/?]+)\/pools/);
  if (m) {
    const mint = decodeURIComponent(m[1]);
    return json({ data: POOLS.filter((p) => p.relationships.base_token.data.id === `solana_${mint}`) });
  }
  const q = url.match(/search\/pools\?query=([^&]*)/);
  if (q) {
    const term = decodeURIComponent(q[1]).toLowerCase();
    return json({ data: POOLS.filter((p) => p.attributes.name.toLowerCase().includes(term)) });
  }
  if (url.includes("/new_pools") || url.includes("/trending_pools")) return json({ data: POOLS });
  return json({ error: "not found" }, 404);
};
