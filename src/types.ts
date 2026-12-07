export const ATTRIBUTION = "Data by CoinGecko API";
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export type DataSource =
  | "coingecko-pro"
  | "coingecko-onchain"
  | "geckoterminal-v2"
  | "dexscreener-solana-fallback"
  | "offline-fixture";

export interface Pool {
  address: string;
  name: string;
  mint: string; // base token mint
  priceUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  liquidityUsd: number;
  volume24hUsd: number;
  buys24h: number;
  sells24h: number;
  buyers24h: number;
  sellers24h: number;
  priceChange24hPct: number;
  priceChange1hPct: number;
  createdAt: string | null;
}

export interface MintInfo {
  mint: string;
  exists: boolean;
  decimals: number | null;
  supply: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  top1Pct: number | null;
  top10Pct: number | null;
}

export interface RiskFlag { code: string; severity: "low" | "medium" | "high"; message: string; points: number }

export interface RiskReport {
  score: number; // 0 (safe) .. 100 (very risky)
  anomalyScore: number; // 0..100 wash-trade / pump anomaly
  level: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  flags: RiskFlag[];
  metrics: Record<string, number | null>;
}

export interface ExitProbe {
  sellUsd: number; route: boolean; outUsd: number | null; slippagePct: number | null; priceImpactPct: number | null; error: string | null;
}
export interface ExitLiquidity {
  source: string;
  status: "ok" | "illiquid" | "no_route" | "unavailable";
  worstSlippagePct: number | null;
  maxSafeExitUsd: number | null;
  impliedRealLiquidityUsd?: number | null;
  paperVsRealRatio?: number | null;
  probes: ExitProbe[];
}
export interface Attestation {
  decision: { mint: string; generatedAt: string; level: string | null; score: number | null; flags: string[]; exitStatus: string | null; worstSlippagePct: number | null };
  decisionDigest: string;
  instruction: { programId: string; keys: never[]; dataUtf8: string; digestSha256: string };
}

export interface Dossier {
  exitLiquidity?: ExitLiquidity | null;
  attestation?: Attestation;
  attribution: typeof ATTRIBUTION;
  dataSource?: DataSource;
  fallbackNotice?: string;
  generatedAt: string;
  mode: "free" | "premium";
  mint: string;
  pool: Pool | null;
  mintInfo: MintInfo | null;
  risk: RiskReport | null;
  verdict: string;
  markdown: string;
  premium?: { otherPools: Pool[]; notes: string[] };
}

export interface CompareEntry {
  rank: number;
  query: string;
  mint: string;
  name: string | null;
  priceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  riskScore: number | null;
  level: RiskReport["level"] | null;
  anomalyScore: number | null;
  exitStatus: ExitLiquidity["status"] | null;
  worstSlippagePct: number | null;
  maxSafeExitUsd: number | null;
  paperVsRealRatio: number | null;
  topFlags: string[];
  verdict: string;
  decisionDigest: string | null;
}

export interface CompareResult {
  attribution: typeof ATTRIBUTION;
  dataSource?: DataSource;
  fallbackNotice?: string;
  generatedAt: string;
  count: number;
  matrix: CompareEntry[];
  recommendedPick: {
    mint: string;
    name: string | null;
    level: RiskReport["level"] | null;
    riskScore: number | null;
    maxSafeExitUsd: number | null;
    safe: boolean;
    summary: string;
  };
  highestRiskWarning: {
    mint: string;
    name: string | null;
    level: RiskReport["level"] | null;
    riskScore: number | null;
    topFlags: string[];
    summary: string;
  };
  markdown: string;
}
