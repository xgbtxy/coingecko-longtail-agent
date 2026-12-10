import type { MintInfo, Pool, RiskFlag, RiskReport, TokenIntel, TradeForensics } from "./types.js";

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));

export interface RiskForensicsContext {
  tokenIntel?: TokenIntel | null;
  tradeForensics?: TradeForensics | null;
  totalIndexedLiquidityUsd?: number | null;
}

/**
 * Distinguishes genuine wash-bot self-churn from normal DEX arbitrage/market-making on 300-swap feeds.
 */
export function classifyPingPongWash(tf: TradeForensics | null | undefined): "high" | "medium" | null {
  if (!tf || tf.pingPongWallets <= 0) return null;
  if (tf.sampledTrades <= 40) {
    if (tf.pingPongWallets >= 2) return "high";
    if (tf.pingPongWallets === 1 && tf.sampledTrades >= 6) return "medium";
    return null;
  }
  // Large live trade window (>40 swaps, e.g. CoinGecko 300-swap tape):
  // Require finite volume/net-flow metrics (never coerce missing fields to 0) + symmetric churn dominance.
  const hasPpVol = typeof tf.pingPongVolumeSharePct === "number" && Number.isFinite(tf.pingPongVolumeSharePct);
  if (!hasPpVol) return null;
  const walletRatio = tf.uniqueWallets > 0 ? tf.pingPongWallets / tf.uniqueWallets : 0;
  const ppVolPct = tf.pingPongVolumeSharePct!;
  if (walletRatio >= 0.6 && ppVolPct >= 75) {
    return "high";
  }
  const hasNetRatio = typeof tf.netFlowRatio === "number" && Number.isFinite(tf.netFlowRatio);
  if (!hasNetRatio) return null;
  const netRatio = tf.netFlowRatio!;
  if (walletRatio >= 0.45 && ppVolPct >= 65 && netRatio <= 0.25) {
    return "high";
  }
  if (walletRatio >= 0.35 && ppVolPct >= 55 && netRatio <= 0.3) {
    return "medium";
  }
  return null;
}

/** Deterministic risk + anomaly scoring. Pure function: same inputs -> same output. */
export function scoreRisk(
  pool: Pool,
  mint: MintInfo | null,
  now = Date.now(),
  extra?: RiskForensicsContext,
): RiskReport {
  const flags: RiskFlag[] = [];
  const add = (code: string, severity: RiskFlag["severity"], message: string, points: number) => flags.push({ code, severity, message, points });

  const liq = pool.liquidityUsd;
  if (liq < 5_000) add("LIQ_CRITICAL", "high", `Liquidity only $${liq.toFixed(0)} - exits are nearly impossible`, 30);
  else if (liq < 25_000) add("LIQ_THIN", "medium", `Thin liquidity $${liq.toFixed(0)}`, 18);
  else if (liq < 100_000) add("LIQ_LOW", "low", `Modest liquidity $${liq.toFixed(0)}`, 6);

  const intel = extra?.tokenIntel ?? null;
  const hasVerifiedIntel =
    intel !== null
    && intel.isHoneypot !== "yes"
    && (intel.gtVerified || (intel.gtScore !== null && intel.gtScore >= 60));
  const isInstitutionalPool =
    liq >= 1_000_000
    && pool.volume24hUsd >= 500_000
    && hasVerifiedIntel;

  const fdv = pool.fdvUsd ?? pool.marketCapUsd;
  const effFdvLiq = Math.max(liq, extra?.totalIndexedLiquidityUsd ?? 0);
  const liqFdv = fdv && fdv > 0 ? effFdvLiq / fdv : null;
  if (liqFdv !== null && !isInstitutionalPool) {
    if (liqFdv < 0.005) add("FDV_LIQ_GAP", "high", `Liquidity is ${(liqFdv * 100).toFixed(2)}% of FDV - price easily manipulated`, 15);
    else if (liqFdv < 0.02) add("FDV_LIQ_LOW", "medium", `Liquidity is ${(liqFdv * 100).toFixed(2)}% of FDV`, 8);
  }

  const volLiq = liq > 0 ? pool.volume24hUsd / liq : null;
  const trades = pool.buys24h + pool.sells24h;
  const traders = pool.buyers24h + pool.sellers24h;
  const tradesPerTrader = traders > 0 ? trades / traders : null;
  let anomaly = 0;
  if (volLiq !== null && volLiq > 30) { anomaly += 40; add("WASH_VOLUME", "high", `24h volume is ${volLiq.toFixed(0)}x liquidity - likely wash trading`, 15); }
  else if (volLiq !== null && volLiq > 10) { anomaly += 20; add("HIGH_TURNOVER", "medium", `24h volume is ${volLiq.toFixed(1)}x liquidity`, 7); }
  const repeatThreshold = isInstitutionalPool ? 20 : 8;
  if (tradesPerTrader !== null && tradesPerTrader > repeatThreshold) { anomaly += 30; add("REPEAT_TRADERS", "medium", `${tradesPerTrader.toFixed(1)} trades per unique trader - bot-like activity`, 8); }

  const buyShare = trades > 0 ? pool.buys24h / trades : null;
  if (buyShare !== null && trades >= 50 && (buyShare > 0.85 || buyShare < 0.15)) {
    anomaly += 15;
    add("IMBALANCE", buyShare < 0.15 ? "high" : "medium", `Buy/sell imbalance: ${(buyShare * 100).toFixed(0)}% buys over ${trades} trades`, buyShare < 0.15 ? 12 : 6);
  }
  const mv = Math.abs(pool.priceChange24hPct);
  if (mv > 300) { anomaly += 15; add("PARABOLIC", "high", `Price moved ${pool.priceChange24hPct.toFixed(0)}% in 24h`, 10); }
  else if (mv > 100) { anomaly += 8; add("BIG_MOVE", "medium", `Price moved ${pool.priceChange24hPct.toFixed(0)}% in 24h`, 5); }
  if (trades < 20) add("LOW_ACTIVITY", "medium", `Only ${trades} trades in 24h`, 8);

  let ageHours: number | null = null;
  if (pool.createdAt) {
    const ts = Date.parse(pool.createdAt);
    if (Number.isFinite(ts)) {
      ageHours = Math.max(0, (now - ts) / 3_600_000);
      if (ageHours < 24) add("NEW_POOL", "medium", `Pool is only ${ageHours.toFixed(1)}h old`, 10);
      else if (ageHours < 24 * 7) add("YOUNG_POOL", "low", `Pool is ${(ageHours / 24).toFixed(1)} days old`, 4);
    }
  }

  if (mint) {
    if (!mint.exists) add("NOT_A_MINT", "high", "Address is not a valid SPL token mint on-chain", 40);
    else {
      if (mint.mintAuthority) add("MINT_AUTH", "high", `Mint authority active (${mint.mintAuthority.slice(0, 6)}...) - supply can be inflated`, 20);
      if (mint.freezeAuthority) add("FREEZE_AUTH", "medium", `Freeze authority active (${mint.freezeAuthority.slice(0, 6)}...) - accounts can be frozen`, 10);
      if (mint.top1Pct !== null && mint.top1Pct > 30) add("TOP1_HOLDER", "high", `Largest holder owns ${mint.top1Pct.toFixed(1)}% (may include LP/vault)`, 12);
      if (mint.top10Pct !== null && mint.top10Pct > 70) add("TOP10_HOLDERS", "high", `Top 10 holders own ${mint.top10Pct.toFixed(1)}%`, 12);
      else if (mint.top10Pct !== null && mint.top10Pct > 50) add("TOP10_MED", "medium", `Top 10 holders own ${mint.top10Pct.toFixed(1)}%`, 6);
    }
  }

  // Fallback to CoinGecko Pro top-10 holder % when public Solana RPC blocks getTokenLargestAccounts (403/429)
  if ((!mint || mint.top10Pct === null) && intel?.holdersTop10Pct !== null && intel?.holdersTop10Pct !== undefined) {
    if (intel.holdersTop10Pct > 70) add("TOP10_HOLDERS", "high", `Top 10 holders own ${intel.holdersTop10Pct.toFixed(1)}% (CoinGecko Onchain)`, 12);
    else if (intel.holdersTop10Pct > 50) add("TOP10_MED", "medium", `Top 10 holders own ${intel.holdersTop10Pct.toFixed(1)}% (CoinGecko Onchain)`, 6);
  }
  if (intel) {
    if (intel.isHoneypot === "yes") {
      add("HONEYPOT_FLAGGED", "high", "CoinGecko Onchain security intel flags token as honeypot (is_honeypot=yes)", 35);
    }
    if (intel.developerHoldingPct !== null && intel.developerHoldingPct >= 15) {
      add("DEV_HOLDING_HIGH", "high", `Developer wallet still holds ${intel.developerHoldingPct.toFixed(1)}% of token supply`, 15);
    } else if (intel.developerHoldingPct !== null && intel.developerHoldingPct >= 5) {
      add("DEV_HOLDING_MED", "medium", `Developer wallet holds ${intel.developerHoldingPct.toFixed(1)}% of token supply`, 8);
    }
    if (intel.gtScore !== null && intel.gtScore < 40) {
      add("LOW_GT_SCORE", "medium", `CoinGecko GT Trust Score is ${intel.gtScore.toFixed(1)}/100 (<40 baseline)`, 8);
    }
    if (
      ageHours !== null
      && ageHours < 24 * 7
      && intel.websites.length === 0
      && !intel.twitterHandle
      && !intel.telegramHandle
    ) {
      add("UNVERIFIED_SOCIALS", "low", "Zero verified website, X/Twitter, or Telegram links in CoinGecko token profile", 4);
    }
  }

  const tf = extra?.tradeForensics ?? null;
  if (tf) {
    const washSeverity = classifyPingPongWash(tf);
    if (washSeverity === "high") {
      anomaly += 25;
      add("PING_PONG_WASH", "high", `${tf.pingPongWallets} wallets executed symmetric buy+sell wash churn (${tf.sampledTrades} sampled trades)`, 14);
    } else if (washSeverity === "medium") {
      anomaly += 12;
      add("PING_PONG_WASH", "medium", `${tf.pingPongWallets} wallet(s) executed round-trip buy+sell swaps in recent window (${tf.sampledTrades} sampled trades)`, 7);
    }
    const domThreshold = isInstitutionalPool ? 80 : 45;
    if (tf.topWalletVolumeSharePct !== null && tf.sampledTrades >= 6 && tf.topWalletVolumeSharePct > domThreshold) {
      anomaly += 20;
      add("WALLET_VOLUME_DOMINANCE", "high", `Single trader wallet accounts for ${tf.topWalletVolumeSharePct.toFixed(1)}% of recent swap volume`, 12);
    }
    if (tf.anomalousTrades >= 2) {
      anomaly += 15;
      add("CG_ANOMALOUS_SWAPS", "medium", `CoinGecko trade feed flagged ${tf.anomalousTrades} anomalous swaps in recent window`, 8);
    }
  }

  const score = clamp(Math.round(flags.reduce((s, f) => s + f.points, 0)));
  const level = score >= 70 ? "CRITICAL" : score >= 45 ? "HIGH" : score >= 20 ? "MEDIUM" : "LOW";
  return {
    score,
    anomalyScore: clamp(anomaly),
    level,
    flags,
    metrics: {
      liquidityUsd: liq,
      volume24hUsd: pool.volume24hUsd,
      liqToFdv: liqFdv,
      volToLiq: volLiq,
      buyShare,
      tradesPerTrader,
      ageHours,
      top1Pct: mint?.top1Pct ?? null,
      top10Pct: mint?.top10Pct ?? intel?.holdersTop10Pct ?? null,
      gtScore: intel?.gtScore ?? null,
      developerHoldingPct: intel?.developerHoldingPct ?? null,
      pingPongWallets: tf?.pingPongWallets ?? null,
      topWalletVolumeSharePct: tf?.topWalletVolumeSharePct ?? null,
    },
  };
}
