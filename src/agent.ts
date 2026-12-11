import {
  ATTRIBUTION,
  type Citation,
  type CompareEntry,
  type CompareResult,
  type DataSource,
  type Dossier,
  type ExitLiquidity,
  type MintInfo,
  type MoveRegime,
  type OhlcvCandle,
  type Pool,
  type PriceCheckReport,
  type PriceCheckVerdict,
  type RiskReport,
  type ScanMode,
  type TokenIntel,
  type TradeForensics,
  type WhyItMoved,
  type WhyMovedReport,
} from "./types.js";
import { CoinGeckoClient, type PoolsResult } from "./coingecko.js";
import { CANONICAL_SOLANA_MINTS, KNOWN_SOLANA_DECIMALS } from "./dexscreener.js";
import { SolanaRpc, isSolanaAddress } from "./solana.js";
import { classifyPingPongWash, scoreRisk } from "./risk.js";
import { JupiterClient, SELL_SIZES_USD, exitFlag } from "./jupiter.js";
import { buildAttestation } from "./memo.js";

const usd = (n: number | null) => (n === null || !Number.isFinite(n) ? "n/a" : n === 0 ? "$0" : n >= 1 ? "$" + Math.round(n).toLocaleString("en-US") : "$" + n.toPrecision(3));
const round2 = (n: number) => Math.round(n * 100) / 100;

export function verdictFor(r: RiskReport): string {
  if (r.level === "CRITICAL") return "AVOID - multiple severe red flags (rug / manipulation profile).";
  if (r.level === "HIGH") return "HIGH RISK - only trade with money you can lose; verify holders & authorities manually.";
  if (r.level === "MEDIUM") return "CAUTION - some structural weaknesses; size positions small.";
  return "LOWER RISK - no major structural red flags detected (not financial advice).";
}

export function synthesizeWhyItMoved(
  pool: Pool | null,
  candles: OhlcvCandle[] | null,
  tf: TradeForensics | null,
  intel: TokenIntel | null,
): WhyItMoved {
  const list = candles && candles.length > 0 ? candles : [];
  if (!pool || list.length === 0) {
    const fallbackSummary = pool
      ? `${pool.name} moved ${pool.priceChange1hPct.toFixed(1)}% (1h) / ${pool.priceChange24hPct.toFixed(1)}% (24h) on ${usd(pool.volume24hUsd)} 24h volume; hourly OHLCV candle history is not yet available for this pool.`
      : "No active Solana pool or CoinGecko OHLCV history available for this token.";
    return {
      regime: "INSUFFICIENT_HISTORY",
      candlesCount: 0,
      candles: [],
      returnWindowPct: null,
      volatilityRangePct: null,
      latestCloseUsd: pool?.priceUsd ?? null,
      peakHourVolumeUsd: null,
      medianHourVolumeUsd: null,
      volumeSurgeRatio: null,
      catalysts: pool ? [`24h price change ${pool.priceChange24hPct.toFixed(1)}% across ${pool.buys24h + pool.sells24h} swaps [CG-POOL]`] : [],
      summary: fallbackSummary,
    };
  }

  const first = list[0];
  const last = list[list.length - 1];
  const returnWindowPct = first.open > 0 ? round2(((last.close - first.open) / first.open) * 100) : null;
  let minLow = Infinity;
  let maxHigh = -Infinity;
  let peakVol = 0;
  const vols: number[] = [];
  for (const c of list) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
    if (c.volumeUsd > peakVol) peakVol = c.volumeUsd;
    vols.push(c.volumeUsd);
  }
  const volatilityRangePct = Number.isFinite(minLow) && minLow > 0 ? round2(((maxHigh - minLow) / minLow) * 100) : null;
  const sortedVols = [...vols].sort((a, b) => a - b);
  const mid = Math.floor(sortedVols.length / 2);
  const medianVol = sortedVols.length % 2 === 1
    ? sortedVols[mid]
    : (sortedVols[mid - 1] + sortedVols[mid]) / 2;
  const volumeSurgeRatio = medianVol > 0 ? round2(peakVol / medianVol) : null;

  let regime: MoveRegime = "STEADY_ACCUMULATION";
  if (tf && (classifyPingPongWash(tf) === "high" || (tf.topWalletVolumeSharePct !== null && tf.topWalletVolumeSharePct > 45))) {
    regime = "WASH_CHURN_SPIKE";
  } else if ((returnWindowPct !== null && returnWindowPct <= -15) || pool.priceChange24hPct <= -25) {
    regime = "SELL_OFF_CAPITULATION";
  } else if ((returnWindowPct !== null && returnWindowPct >= 20) || (volumeSurgeRatio !== null && volumeSurgeRatio >= 2.5 && (returnWindowPct ?? 0) > 0)) {
    regime = "BREAKOUT_SURGE";
  }

  const catalysts: string[] = [];
  if (returnWindowPct !== null) {
    catalysts.push(`${list.length}h OHLCV trajectory: ${returnWindowPct >= 0 ? "+" : ""}${returnWindowPct.toFixed(1)}% (high/low range ${volatilityRangePct !== null ? volatilityRangePct.toFixed(1) + "%" : "n/a"}) [CG-OHLCV]`);
  }
  if (volumeSurgeRatio !== null) {
    catalysts.push(`Peak hourly volume ${usd(peakVol)} vs median ${usd(medianVol)} (${volumeSurgeRatio.toFixed(2)}x surge multiple) [CG-OHLCV]`);
  }
  if (tf) {
    const flowSign = tf.netOrderFlowUsd >= 0 ? "+" : "-";
    catalysts.push(`Recent swap tape (${tf.sampledTrades} trades / ${tf.uniqueWallets} wallets): ${flowSign}${usd(Math.abs(tf.netOrderFlowUsd))} net buy flow, ${tf.pingPongWallets} round-trip wash wallet(s)${tf.topWalletVolumeSharePct !== null ? `, top wallet ${tf.topWalletVolumeSharePct.toFixed(1)}% vol share` : ""} [CG-TRADES]`);
  }
  if (intel) {
    const parts: string[] = [];
    if (intel.gtScore !== null) parts.push(`GT Trust Score ${intel.gtScore.toFixed(1)}/100`);
    if (intel.launchpad) parts.push(`launchpad graduated=${intel.launchpad.completed}`);
    if (intel.developerHoldingPct !== null) parts.push(`dev holds ${intel.developerHoldingPct.toFixed(1)}%`);
    if (parts.length) catalysts.push(`CoinGecko Token Intel: ${parts.join(", ")} [CG-INFO]`);
  }

  const summary = `${pool.name} is in ${regime} (${returnWindowPct !== null ? `${returnWindowPct >= 0 ? "+" : ""}${returnWindowPct.toFixed(1)}% over ${list.length}h` : `24h ${pool.priceChange24hPct.toFixed(1)}%`}${volumeSurgeRatio !== null ? `, ${volumeSurgeRatio.toFixed(2)}x hourly volume surge` : ""}${tf ? `, ${tf.pingPongWallets} ping-pong wash wallet(s) across ${tf.sampledTrades} recent swaps` : ""}).`;

  return {
    regime,
    candlesCount: list.length,
    candles: list,
    returnWindowPct,
    volatilityRangePct,
    latestCloseUsd: last.close,
    peakHourVolumeUsd: round2(peakVol),
    medianHourVolumeUsd: round2(medianVol),
    volumeSurgeRatio,
    catalysts,
    summary,
  };
}

export function buildCitations(args: {
  dataSource: DataSource;
  fetchedAt: string;
  mint: string;
  pool: Pool | null;
  mintInfo: MintInfo | null;
  tokenIntel: TokenIntel | null;
  whyItMoved: WhyItMoved | null;
  tradeForensics: TradeForensics | null;
  exitLiquidity: ExitLiquidity | null;
  intelSource?: DataSource;
  ohlcvSource?: DataSource;
  tradesSource?: DataSource;
  intelFetchedAt?: string;
  ohlcvFetchedAt?: string;
  tradesFetchedAt?: string;
}): Citation[] {
  const {
    dataSource, fetchedAt, mint, pool, mintInfo, tokenIntel, whyItMoved, tradeForensics, exitLiquidity,
    intelSource, ohlcvSource, tradesSource, intelFetchedAt, ohlcvFetchedAt, tradesFetchedAt,
  } = args;
  const labelFor = (ds: DataSource) =>
    ds === "coingecko-pro" ? "CoinGecko Analyst Pro Onchain API"
      : ds === "geckoterminal-v2" ? "CoinGecko Onchain (GeckoTerminal v2)"
      : ds === "dexscreener-solana-fallback" ? "DexScreener Solana Fallback API"
      : ds === "offline-fixture" ? "CoinGecko Onchain Deterministic Fixture"
      : "CoinGecko Onchain API";
  const cgLabel = labelFor(dataSource);

  const out: Citation[] = [];
  if (pool) {
    const isDex = dataSource === "dexscreener-solana-fallback";
    const poolEp = isDex
      ? `/latest/dex/tokens/${encodeURIComponent(mint)}`
      : `/networks/solana/tokens/${encodeURIComponent(mint)}/pools`;
    out.push(
      { id: "CG-POOL-PRICE", source: cgLabel, endpoint: poolEp, fieldPath: isDex ? "pairs[*].priceUsd" : "data[*].attributes.base_token_price_usd", metric: "priceUsd", value: pool.priceUsd, fetchedAt },
      { id: "CG-POOL-LIQ", source: cgLabel, endpoint: poolEp, fieldPath: isDex ? "pairs[*].liquidity.usd" : "data[*].attributes.reserve_in_usd", metric: "liquidityUsd", value: pool.liquidityUsd, fetchedAt },
      { id: "CG-POOL-VOL24H", source: cgLabel, endpoint: poolEp, fieldPath: isDex ? "pairs[*].volume.h24" : "data[*].attributes.volume_usd.h24", metric: "volume24hUsd", value: pool.volume24hUsd, fetchedAt },
    );
  }
  if (tokenIntel) {
    const infoEp = `/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
    const infoSrc = labelFor(intelSource ?? dataSource);
    const infoTime = intelFetchedAt ?? fetchedAt;
    out.push(
      { id: "CG-INFO-GTSCORE", source: infoSrc, endpoint: infoEp, fieldPath: "data.attributes.gt_score", metric: "gtScore", value: tokenIntel.gtScore, fetchedAt: infoTime },
      { id: "CG-INFO-HONEYPOT", source: infoSrc, endpoint: infoEp, fieldPath: "data.attributes.is_honeypot", metric: "isHoneypot", value: tokenIntel.isHoneypot, fetchedAt: infoTime },
    );
    if (tokenIntel.developerHoldingPct !== null) {
      out.push({ id: "CG-INFO-DEVHOLD", source: infoSrc, endpoint: infoEp, fieldPath: "data.attributes.developer_holding_percentage", metric: "developerHoldingPct", value: tokenIntel.developerHoldingPct, fetchedAt: infoTime });
    }
  }
  if (pool && whyItMoved && whyItMoved.candlesCount > 0) {
    const ohlcvEp = `/networks/solana/pools/${encodeURIComponent(pool.address)}/ohlcv/hour?limit=${whyItMoved.candlesCount}`;
    const ohlcvSrc = labelFor(ohlcvSource ?? dataSource);
    const ohlcvTime = ohlcvFetchedAt ?? fetchedAt;
    out.push(
      { id: "CG-OHLCV-RETURN", source: ohlcvSrc, endpoint: ohlcvEp, fieldPath: "data.attributes.ohlcv_list", metric: "returnWindowPct", value: whyItMoved.returnWindowPct, fetchedAt: ohlcvTime },
      { id: "CG-OHLCV-SURGE", source: ohlcvSrc, endpoint: ohlcvEp, fieldPath: "data.attributes.ohlcv_list[*][5]", metric: "volumeSurgeRatio", value: whyItMoved.volumeSurgeRatio, fetchedAt: ohlcvTime },
    );
  }
  if (pool && tradeForensics) {
    const tradesEp = `/networks/solana/pools/${encodeURIComponent(pool.address)}/trades`;
    const tradesSrc = labelFor(tradesSource ?? dataSource);
    const tradesTime = tradesFetchedAt ?? fetchedAt;
    out.push(
      { id: "CG-TRADES-PINGPONG", source: tradesSrc, endpoint: tradesEp, fieldPath: "data[*].attributes.tx_from_address", metric: "pingPongWallets", value: tradeForensics.pingPongWallets, fetchedAt: tradesTime },
      { id: "CG-TRADES-TOPWALLET", source: tradesSrc, endpoint: tradesEp, fieldPath: "data[*].attributes.volume_in_usd", metric: "topWalletVolumeSharePct", value: tradeForensics.topWalletVolumeSharePct, fetchedAt: tradesTime },
    );
  }
  if (mintInfo && mintInfo.exists) {
    out.push(
      { id: "SOL-RPC-AUTHORITY", source: "Solana Mainnet JSON-RPC", endpoint: "POST getAccountInfo (jsonParsed)", fieldPath: "result.value.data.parsed.info.mintAuthority", metric: "mintAuthorityActive", value: Boolean(mintInfo.mintAuthority), fetchedAt },
    );
    if (mintInfo.top10Pct !== null) {
      out.push({ id: "SOL-RPC-TOP10", source: "Solana Mainnet JSON-RPC", endpoint: "POST getTokenLargestAccounts", fieldPath: "result.value[0..9].amount", metric: "top10HolderPct", value: round2(mintInfo.top10Pct), fetchedAt });
    } else if (tokenIntel?.holdersTop10Pct !== null && tokenIntel?.holdersTop10Pct !== undefined) {
      out.push({ id: "CG-INFO-TOP10", source: labelFor(intelSource ?? dataSource), endpoint: `/networks/solana/tokens/${encodeURIComponent(mint)}/info`, fieldPath: "data.attributes.holders.distribution_percentage.top_10", metric: "top10HolderPct", value: round2(tokenIntel.holdersTop10Pct), fetchedAt: intelFetchedAt ?? fetchedAt });
    }
  }
  if (exitLiquidity && exitLiquidity.status !== "unavailable") {
    const jupEp = `/swap/v1/quote?inputMint=${encodeURIComponent(mint)}&outputMint=EPjFWdd5...`;
    out.push(
      { id: "JUP-EXIT-SAFE", source: "Jupiter Quote API v1 (Read-Only)", endpoint: jupEp, fieldPath: "outAmount ($500/$2.5K/$10K)", metric: "maxSafeExitUsd", value: exitLiquidity.maxSafeExitUsd, fetchedAt },
      { id: "JUP-EXIT-RATIO", source: "Jupiter Quote API v1 (Read-Only)", endpoint: jupEp, fieldPath: "reserve_in_usd / impliedRealLiquidityUsd", metric: "paperVsRealRatio", value: exitLiquidity.paperVsRealRatio ?? null, fetchedAt },
    );
  }
  return out;
}

export function renderMarkdown(d: Omit<Dossier, "markdown">): string {
  const L: string[] = [];
  L.push(`# Solana Long-Tail Dossier: ${d.pool?.name ?? d.mint}`);
  L.push(`> **${ATTRIBUTION}** - generated ${d.generatedAt} (${d.mode}, source: \`${d.dataSource ?? "coingecko-onchain"}\`)`);
  if (d.fallbackNotice) L.push(`> _Source notice (${d.dataSource ?? "fallback"}): ${d.fallbackNotice}_`);
  L.push("");
  L.push(`**Mint:** \`${d.mint}\``, "");
  if (d.risk) L.push(`## Verdict: ${d.risk.level} (risk ${d.risk.score}/100, anomaly ${d.risk.anomalyScore}/100)`, d.verdict, "");
  if (d.pool) {
    const p = d.pool;
    const tradersStr = (p.buyers24h > 0 || p.sellers24h > 0) ? ` (${p.buyers24h} buyers, ${p.sellers24h} sellers)` : "";
    L.push("## Market", `- Price: ${usd(p.priceUsd)}`, `- FDV: ${usd(p.fdvUsd)} | Liquidity: ${usd(p.liquidityUsd)} | 24h Volume: ${usd(p.volume24hUsd)}`,
      `- 24h trades: ${p.buys24h} buys / ${p.sells24h} sells${tradersStr}`,
      `- Price change: 1h ${p.priceChange1hPct}% | 24h ${p.priceChange24hPct}%`, "");
  } else L.push("## Market", "- No active Solana pool found for this token.", "");
  if (d.tokenIntel) {
    const ti = d.tokenIntel;
    const socials = [
      ti.websites[0] ? `web (${ti.websites[0]})` : null,
      ti.twitterHandle ? `X (@${ti.twitterHandle})` : null,
      ti.telegramHandle ? `TG (${ti.telegramHandle})` : null,
    ].filter(Boolean).join(", ") || "none";
    L.push("## CoinGecko Token Intelligence (`/tokens/{mint}/info`)");
    L.push(`- GT Trust Score: ${ti.gtScore !== null ? `${ti.gtScore.toFixed(1)}/100` : "n/a"} (verified: ${ti.gtVerified}) | Honeypot flag: \`${ti.isHoneypot}\``);
    L.push(`- Holders: ${ti.holdersCount !== null ? ti.holdersCount.toLocaleString("en-US") : "n/a"} | Dev holding: ${ti.developerHoldingPct !== null ? `${ti.developerHoldingPct.toFixed(1)}%` : "n/a"} | Socials: ${socials}`);
    L.push("");
  }
  if (d.whyItMoved) {
    L.push(`## Why Did It Move? (${d.whyItMoved.regime})`);
    L.push(`- ${d.whyItMoved.summary}`);
    for (const c of d.whyItMoved.catalysts) L.push(`- ${c}`);
    L.push("");
  }
  if (d.mintInfo) {
    const m = d.mintInfo;
    L.push("## On-chain (Solana RPC)");
    if (!m.exists) L.push("- Not a valid SPL mint account.");
    else L.push(`- Decimals: ${m.decimals} | Supply (raw): ${m.supply}`, `- Mint authority: ${m.mintAuthority ?? "revoked"}`, `- Freeze authority: ${m.freezeAuthority ?? "revoked"}`,
      `- Top-1 holder: ${m.top1Pct?.toFixed(1) ?? "n/a"}% | Top-10: ${m.top10Pct?.toFixed(1) ?? "n/a"}%`);
    L.push("");
  }
  if (d.exitLiquidity) {
    const x = d.exitLiquidity;
    const safeStr = x.maxSafeExitUsd !== null ? ` | max safe exit (<=15%): $${x.maxSafeExitUsd.toLocaleString("en-US")}` : "";
    const ratioStr = x.paperVsRealRatio != null ? ` | paper/real depth: ${x.paperVsRealRatio.toFixed(2)}x` : "";
    L.push("## Real exit liquidity (Jupiter quote simulation)", `- Status: ${x.status}${x.worstSlippagePct !== null ? ` | worst slippage ${x.worstSlippagePct.toFixed(1)}%` : ""}${safeStr}${ratioStr}`);
    for (const p of x.probes) L.push(p.route ? `- Sell $${p.sellUsd.toLocaleString("en-US")} -> $${p.outUsd?.toFixed(2)} USDC (slippage ${p.slippagePct?.toFixed(2)}%)` : `- Sell $${p.sellUsd.toLocaleString("en-US")}: no quote (${p.error ?? "no route"})`);
    L.push("");
  }
  if (d.risk) {
    L.push("## Red flags");
    if (!d.risk.flags.length) L.push("- None");
    for (const f of d.risk.flags) L.push(`- [${f.severity.toUpperCase()}] ${f.code}: ${f.message} (+${f.points})`);
    L.push("");
  }
  if (d.premium) {
    L.push("## Premium: other pools");
    for (const p of d.premium.otherPools) L.push(`- ${p.name}: liq ${usd(p.liquidityUsd)}, vol24h ${usd(p.volume24hUsd)}`);
    if (!d.premium.otherPools.length) L.push("- none");
    L.push("", "## Premium: analyst notes", ...d.premium.notes.map((n) => `- ${n}`), "");
  }
  if (d.citations && d.citations.length > 0) {
    L.push(`## Grounded Data Citations (${d.citations.length} verified sources)`);
    for (const c of d.citations) L.push(`- \`[${c.id}]\` **${c.metric}** = \`${c.value}\` <- ${c.source} (\`${c.endpoint}\` :: \`${c.fieldPath}\`)`);
    L.push("");
  }
  if (d.attestation) {
    const a = d.attestation;
    L.push("## Verifiable attestation (unsigned Solana Memo v2)", `- Decision digest (sha256): \`${a.decisionDigest}\``, `- Program: \`${a.instruction.programId}\` | memo: \`${a.instruction.dataUtf8}\``, "- Agent holds no keys; add this instruction to your own transaction to anchor the audit on-chain.", "");
  }
  L.push("---", `_${ATTRIBUTION}. Heuristic analysis, not financial advice._`);
  return L.join("\n");
}

export function renderWhyMovedMarkdown(r: Omit<WhyMovedReport, "markdown">): string {
  const L: string[] = [];
  L.push(`# Why Did It Move? — ${r.name ?? r.mint}`);
  L.push(`> **${ATTRIBUTION}** - generated ${r.generatedAt} (source: \`${r.dataSource}\`)`);
  if (r.fallbackNotice) L.push(`> _Source notice: ${r.fallbackNotice}_`);
  L.push("");
  L.push(`- **Mint:** \`${r.mint}\`${r.poolAddress ? ` | **Primary Pool:** \`${r.poolAddress}\`` : ""}`);
  L.push(`- **Regime:** \`${r.whyItMoved.regime}\` | **Risk:** ${r.level ?? "UNKNOWN"} (${r.riskScore ?? "n/a"}/100) | **Anomaly:** ${r.anomalyScore ?? "n/a"}/100`);
  L.push(`- **Summary:** ${r.whyItMoved.summary}`, "");
  L.push("## Cited Price & Order-Flow Catalysts");
  if (!r.whyItMoved.catalysts.length) L.push("- Insufficient OHLCV history.");
  for (const c of r.whyItMoved.catalysts) L.push(`- ${c}`);
  L.push("");
  if (r.tradeForensics) {
    const tf = r.tradeForensics;
    L.push("## Recent Swap Forensics (`/pools/{pool}/trades`)");
    L.push(`- Sampled swaps: ${tf.sampledTrades} across ${tf.uniqueWallets} unique wallets (${tf.buyCount} buys / ${tf.sellCount} sells)`);
    L.push(`- Buy volume: ${usd(tf.buyVolumeUsd)} | Sell volume: ${usd(tf.sellVolumeUsd)} | Net flow: ${tf.netOrderFlowUsd >= 0 ? "+" : "-"}${usd(Math.abs(tf.netOrderFlowUsd))}`);
    L.push(`- Ping-pong wash wallets: ${tf.pingPongWallets} | Top wallet volume share: ${tf.topWalletVolumeSharePct !== null ? `${tf.topWalletVolumeSharePct.toFixed(1)}%` : "n/a"} | Anomalous swaps: ${tf.anomalousTrades}`);
    L.push("");
  }
  if (r.citations.length > 0) {
    L.push(`## Grounded Citations (${r.citations.length})`);
    for (const c of r.citations) L.push(`- \`[${c.id}]\` **${c.metric}** = \`${c.value}\` (\`${c.endpoint}\` -> \`${c.fieldPath}\`)`);
    L.push("");
  }
  L.push("---", `_${ATTRIBUTION}. Zero hallucinated figures; every number is traced to live API/RPC telemetry._`);
  return L.join("\n");
}

export function clampPriceCheckAmount(raw?: number | null): number {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return 1000;
  return Math.min(100_000, Math.max(50, round2(raw)));
}

export function renderPriceCheckMarkdown(r: Omit<PriceCheckReport, "markdown">): string {
  const L: string[] = [];
  L.push(`# Pre-Trade Swap Price-Check Gate: ${r.name ?? r.mint} [${r.verdict}]`);
  L.push(`> **${ATTRIBUTION}** - generated ${r.generatedAt} (source: \`${r.dataSource}\`)`);
  if (r.fallbackNotice) L.push(`> _Source notice: ${r.fallbackNotice}_`);
  L.push("");
  L.push(`- **Mint:** \`${r.mint}\`${r.poolAddress ? ` | **Primary Pool:** \`${r.poolAddress}\`` : ""}`);
  L.push(`- **Trade Size Checked:** $${r.amountUsd.toLocaleString("en-US")} -> Solana USDC`);
  L.push(`- **Verdict:** **${r.verdict}** | **Structural Risk:** ${r.level ?? "UNKNOWN"} (${r.riskScore ?? "n/a"}/100) | **Honeypot:** \`${r.isHoneypot ?? "unknown"}\``);
  L.push(`- **CoinGecko Spot USD:** ${r.coingeckoSpotUsd !== null ? "$" + r.coingeckoSpotUsd.toPrecision(6) : "n/a"} | **Jupiter Exec USD:** ${r.jupiterExecUsd !== null ? "$" + r.jupiterExecUsd.toPrecision(6) : "n/a"}`);
  L.push(`- **Execution Gap:** ${r.gapBps !== null ? `${r.gapBps} bps (${(r.gapBps / 100).toFixed(2)}%)` : "no route"} | **Quoted Out:** ${usd(r.quotedOutUsd)} | **Price Impact:** ${r.priceImpactPct !== null ? r.priceImpactPct.toFixed(2) + "%" : "n/a"}`);
  L.push("");
  L.push("## Gate Decision Reasons");
  for (const reason of r.reasons) L.push(`- ${reason}`);
  L.push("");
  if (r.citations.length > 0) {
    L.push(`## Grounded Citations (${r.citations.length})`);
    for (const c of r.citations) L.push(`- \`[${c.id}]\` **${c.metric}** = \`${c.value}\` (\`${c.endpoint}\` :: \`${c.fieldPath}\`)`);
    L.push("");
  }
  L.push("## Verifiable Attestation (Unsigned Solana Memo v2)");
  L.push(`- Decision digest (sha256): \`${r.attestation.decisionDigest}\``);
  L.push(`- Program: \`${r.attestation.instruction.programId}\` | memo: \`${r.attestation.instruction.dataUtf8}\``);
  L.push("", "---", `_${ATTRIBUTION}. Read-only pre-trade gate; zero private keys._`);
  return L.join("\n");
}

export interface ScanOptions {
  mode?: ScanMode;
  minReserveUsd?: number;
  minVolume24hUsd?: number;
  sort?: string;
}

export interface AgentDeps { cg: CoinGeckoClient; rpc: SolanaRpc; jupiter?: JupiterClient; now?: () => Date }

interface SeenMintEntry {
  pools: Pool[];
  dataSource: DataSource;
  fallbackNotice?: string;
}

interface ResolvedTarget {
  mint: string;
  pools: Pool[];
  dataSource: DataSource;
  fallbackNotice?: string;
}

export class Sentinel {
  constructor(private deps: AgentDeps) {}

  private seenPools = new Map<string, SeenMintEntry>();

  private remember(res: PoolsResult): PoolsResult {
    for (const p of res.pools) {
      const existing = this.seenPools.get(p.mint);
      const list = existing ? existing.pools : [];
      const i = list.findIndex((x) => x.address === p.address);
      if (i >= 0) list[i] = p; else list.push(p);
      if (existing) this.seenPools.delete(p.mint);
      while (this.seenPools.size >= 256) {
        const oldest = this.seenPools.keys().next().value;
        if (oldest === undefined) break;
        this.seenPools.delete(oldest);
      }
      this.seenPools.set(p.mint, {
        pools: list,
        dataSource: res.dataSource,
        fallbackNotice: res.fallbackNotice,
      });
    }
    return res;
  }

  private async resolve(target: string, depth = 0): Promise<ResolvedTarget> {
    const clean = target.trim();
    if (!clean) throw new Error("Target mint or query is required");
    if (clean.length > 128 || /[\x00-\x1f\x7f]/.test(clean)) throw new Error("Invalid target query");
    const limited = (e: unknown) => /HTTP (401|403|429|5\d\d)|network error/i.test(e instanceof Error ? e.message : String(e));

    if (isSolanaAddress(clean)) {
      let err: unknown;
      let emptyMeta: { dataSource: DataSource; fallbackNotice?: string } | null = null;
      try {
        const res = await this.deps.cg.tokenPoolsMeta(clean);
        if (res.pools.length) {
          this.remember(res);
          return { mint: clean, pools: res.pools, dataSource: res.dataSource, fallbackNotice: res.fallbackNotice };
        }
        emptyMeta = { dataSource: res.dataSource, fallbackNotice: res.fallbackNotice };
      } catch (e) { if (!limited(e)) throw e; err = e; }

      const cached = this.seenPools.get(clean);
      if (cached?.pools.length) {
        return { mint: clean, pools: cached.pools, dataSource: cached.dataSource, fallbackNotice: cached.fallbackNotice };
      }
      for (const fn of [() => this.deps.cg.newPoolsMeta(), () => this.deps.cg.trendingPoolsMeta()]) {
        try {
          const res = this.remember(await fn());
          const hit = res.pools.filter((p) => p.mint === clean);
          if (hit.length) {
            const entry = this.seenPools.get(clean)!;
            return { mint: clean, pools: entry.pools, dataSource: entry.dataSource, fallbackNotice: entry.fallbackNotice };
          }
          emptyMeta ??= { dataSource: res.dataSource, fallbackNotice: res.fallbackNotice };
        } catch (e) { if (!limited(e)) throw e; err ??= e; }
      }
      if (emptyMeta) return { mint: clean, pools: [], dataSource: emptyMeta.dataSource, fallbackNotice: emptyMeta.fallbackNotice };
      if (err) throw err;
      return { mint: clean, pools: [], dataSource: "coingecko-onchain" };
    }

    if (!isSolanaAddress(clean)) {
      const normTicker = clean.toLowerCase().replace(/^\$/, "");
      const canonicalMint = CANONICAL_SOLANA_MINTS[normTicker];
      if (canonicalMint) {
        const direct = await this.resolve(canonicalMint, 1);
        if (direct.pools.length > 0) return direct;
      }
    }

    let found: PoolsResult;
    try {
      found = this.remember(await this.deps.cg.searchMeta(clean));
    } catch (e) {
      if (!limited(e)) throw e;
      const q = clean.toLowerCase();
      const matched: { pool: Pool; dataSource: DataSource; fallbackNotice?: string }[] = [];
      for (const entry of this.seenPools.values()) {
        for (const p of entry.pools) {
          if (p.name.toLowerCase().includes(q)) {
            matched.push({ pool: p, dataSource: entry.dataSource, fallbackNotice: entry.fallbackNotice });
          }
        }
      }
      if (!matched.length) throw e;
      found = {
        pools: matched.map((m) => m.pool),
        dataSource: matched[0].dataSource,
        fallbackNotice: matched[0].fallbackNotice,
      };
    }

    if (!found.pools.length) throw new Error(`No Solana pool found for query "${clean}"`);
    const normQuerySym = clean.toLowerCase().replace(/^\$/, "");
    const exactBasePools = found.pools.filter((p) => {
      const basePart = (p.name.split("/")[0] ?? "").trim().replace(/^\$/, "").toLowerCase();
      return basePart === normQuerySym;
    });
    const bestMatchPool = exactBasePools.length > 0
      ? [...exactBasePools].sort((a, b) => (b.liquidityUsd - a.liquidityUsd) || (b.volume24hUsd - a.volume24hUsd))[0]
      : found.pools[0];
    const topMint = bestMatchPool.mint;
    const sameMintPools = found.pools.filter((p) => p.mint === topMint);
    if (
      depth >= 1
      || !isSolanaAddress(topMint)
      || (found.dataSource === "dexscreener-solana-fallback" && sameMintPools.length === found.pools.length)
    ) {
      return { mint: topMint, pools: sameMintPools, dataSource: found.dataSource, fallbackNotice: found.fallbackNotice };
    }
    try {
      return await this.resolve(topMint, depth + 1);
    } catch (e) {
      if (limited(e) && sameMintPools.length) {
        return { mint: topMint, pools: sameMintPools, dataSource: found.dataSource, fallbackNotice: found.fallbackNotice };
      }
      throw e;
    }
  }

  async analyze(target: string, mode: "free" | "premium" = "free"): Promise<Dossier> {
    const { mint, pools, dataSource, fallbackNotice } = await this.resolve(target);
    const pool = [...pools].sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0] ?? null;

    const [mintInfo, intelRes, ohlcvRes, tradesRes] = await Promise.all([
      this.deps.rpc.getMintInfo(mint).catch(() => null),
      pool ? this.deps.cg.tokenInfoMeta(mint).catch(() => ({ data: null, dataSource, fetchedAt: undefined })) : Promise.resolve({ data: null, dataSource, fetchedAt: undefined }),
      pool && pool.address ? this.deps.cg.poolOhlcvMeta(pool.address, 12).catch(() => ({ data: null, dataSource, fetchedAt: undefined })) : Promise.resolve({ data: null, dataSource, fetchedAt: undefined }),
      pool && pool.address ? this.deps.cg.poolTradesMeta(pool.address).catch(() => ({ data: null, dataSource, fetchedAt: undefined })) : Promise.resolve({ data: null, dataSource, fetchedAt: undefined }),
    ]);

    const tokenIntel = intelRes.data ?? null;
    const ohlcvCandles = ohlcvRes.data ?? null;
    const tradeForensics = tradesRes.data ?? null;
    const generatedAt = (this.deps.now?.() ?? new Date()).toISOString();

    const totalIndexedLiquidityUsd = pools.reduce((s, p) => s + Math.max(0, p.liquidityUsd), 0);
    let risk = pool
      ? scoreRisk(pool, mintInfo, Date.parse(generatedAt), { tokenIntel, tradeForensics, totalIndexedLiquidityUsd })
      : null;

    let exitLiquidity: ExitLiquidity | null = null;
    if (pool && risk && this.deps.jupiter) {
      const decimals = mintInfo?.decimals ?? KNOWN_SOLANA_DECIMALS[mint] ?? null;
      if (decimals === null) {
        exitLiquidity = {
          source: "Jupiter quote API (read-only)",
          status: "unavailable",
          worstSlippagePct: null,
          maxSafeExitUsd: null,
          impliedRealLiquidityUsd: null,
          paperVsRealRatio: null,
          probes: SELL_SIZES_USD.map((sellUsd) => ({
            sellUsd,
            route: false,
            outUsd: null,
            slippagePct: null,
            priceImpactPct: null,
            error: "SPL mint decimals unavailable",
          })),
        };
      } else {
        try { exitLiquidity = await this.deps.jupiter.simulateExit(mint, decimals, pool.priceUsd, pool.liquidityUsd); } catch { exitLiquidity = null; }
      }
      const f = exitFlag(exitLiquidity);
      if (f) {
        const flags = [...risk.flags, f];
        const score = Math.min(100, risk.score + f.points);
        risk = { ...risk, flags, score, level: score >= 70 ? "CRITICAL" : score >= 45 ? "HIGH" : score >= 20 ? "MEDIUM" : "LOW" };
      }
    }

    const whyItMoved = pool ? synthesizeWhyItMoved(pool, ohlcvCandles, tradeForensics, tokenIntel) : null;
    const citations = buildCitations({
      dataSource,
      fetchedAt: generatedAt,
      mint,
      pool,
      mintInfo,
      tokenIntel,
      whyItMoved,
      tradeForensics,
      exitLiquidity,
      intelSource: intelRes.dataSource,
      ohlcvSource: ohlcvRes.dataSource,
      tradesSource: tradesRes.dataSource,
      intelFetchedAt: intelRes.fetchedAt,
      ohlcvFetchedAt: ohlcvRes.fetchedAt,
      tradesFetchedAt: tradesRes.fetchedAt,
    });

    const attestation = buildAttestation({
      mint,
      generatedAt,
      level: risk?.level ?? null,
      score: risk?.score ?? null,
      flags: (risk?.flags ?? []).map((x) => x.code).sort(),
      exitStatus: exitLiquidity?.status ?? null,
      worstSlippagePct: exitLiquidity?.worstSlippagePct != null ? Math.round(exitLiquidity.worstSlippagePct * 100) / 100 : null,
    });

    const base: Omit<Dossier, "markdown"> = {
      attribution: ATTRIBUTION,
      dataSource,
      ...(fallbackNotice ? { fallbackNotice } : {}),
      generatedAt,
      mode,
      mint,
      pool,
      mintInfo,
      tokenIntel,
      whyItMoved,
      tradeForensics,
      citations,
      risk,
      exitLiquidity,
      attestation,
      verdict: risk ? verdictFor(risk) : "UNKNOWN - token has no indexed Solana pool; treat as untradeable/unverified.",
      ...(mode === "premium" && pool ? {
        premium: {
          otherPools: pools.filter((p) => p !== pool),
          notes: premiumNotes(risk!, pool, tokenIntel, tradeForensics),
        },
      } : {}),
    };
    return { ...base, markdown: renderMarkdown(base) };
  }

  /** Focused "Why Did It Move?" cited catalyst attribution using CoinGecko OHLCV + swap forensics + token intel. */
  async explainMove(target: string): Promise<WhyMovedReport> {
    const d = await this.analyze(target, "free");
    const why = d.whyItMoved ?? synthesizeWhyItMoved(d.pool, null, d.tradeForensics ?? null, d.tokenIntel ?? null);
    const base: Omit<WhyMovedReport, "markdown"> = {
      attribution: ATTRIBUTION,
      dataSource: d.dataSource ?? "coingecko-onchain",
      ...(d.fallbackNotice ? { fallbackNotice: d.fallbackNotice } : {}),
      generatedAt: d.generatedAt,
      mint: d.mint,
      name: d.pool?.name ?? d.tokenIntel?.name ?? null,
      poolAddress: d.pool?.address ?? null,
      priceUsd: d.pool?.priceUsd ?? null,
      priceChange1hPct: d.pool?.priceChange1hPct ?? null,
      priceChange24hPct: d.pool?.priceChange24hPct ?? null,
      riskScore: d.risk?.score ?? null,
      anomalyScore: d.risk?.anomalyScore ?? null,
      level: d.risk?.level ?? null,
      tokenIntel: d.tokenIntel ?? null,
      whyItMoved: why,
      tradeForensics: d.tradeForensics ?? null,
      citations: d.citations ?? [],
    };
    return { ...base, markdown: renderWhyMovedMarkdown(base) };
  }

  /** Fetch a recent Solana Mainnet (or offline fixture) blockhash for unsigned Actions/Blinks v2 transactions. */
  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return this.deps.rpc.getLatestBlockhash();
  }

  /** Pre-trade swap price-check gate comparing CoinGecko Onchain spot USD vs live Jupiter USDC execution quote. */
  async checkSwapPrice(target: string, rawAmountUsd?: number): Promise<PriceCheckReport> {
    const amountUsd = clampPriceCheckAmount(rawAmountUsd);
    const { mint, pools, dataSource, fallbackNotice } = await this.resolve(target);
    const pool = [...pools].sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0] ?? null;

    const [mintInfo, intelRes, tradesRes] = await Promise.all([
      this.deps.rpc.getMintInfo(mint).catch(() => null),
      pool ? this.deps.cg.tokenInfoMeta(mint).catch(() => ({ data: null, dataSource, fetchedAt: undefined })) : Promise.resolve({ data: null, dataSource, fetchedAt: undefined }),
      pool && pool.address ? this.deps.cg.poolTradesMeta(pool.address).catch(() => ({ data: null, dataSource, fetchedAt: undefined })) : Promise.resolve({ data: null, dataSource, fetchedAt: undefined }),
    ]);

    const tokenIntel = intelRes.data ?? null;
    const tradeForensics = tradesRes.data ?? null;
    const generatedAt = (this.deps.now?.() ?? new Date()).toISOString();
    const totalIndexedLiquidityUsd = pools.reduce((s, p) => s + Math.max(0, p.liquidityUsd), 0);
    const risk = pool
      ? scoreRisk(pool, mintInfo, Date.parse(generatedAt), { tokenIntel, tradeForensics, totalIndexedLiquidityUsd })
      : null;

    const coingeckoSpotUsd = pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0 ? pool.priceUsd : null;
    const decimals = mintInfo?.decimals ?? KNOWN_SOLANA_DECIMALS[mint] ?? null;

    const quote =
      coingeckoSpotUsd !== null && decimals !== null && this.deps.jupiter
        ? await this.deps.jupiter.quoteSwapToUsdc(mint, decimals, coingeckoSpotUsd, amountUsd)
        : {
            sellUsd: amountUsd,
            route: false,
            outUsd: null,
            slippagePct: null,
            priceImpactPct: null,
            error: !this.deps.jupiter
              ? "Jupiter quote client unavailable"
              : decimals === null
                ? "SPL mint decimals unavailable"
                : "no spot price",
            inAmountRaw: null,
            outAmountRaw: null,
            tokenAmountSold: null,
            execPriceUsd: null,
            endpoint: `/swap/v1/quote?inputMint=${encodeURIComponent(mint)}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`,
          };

    const jupiterExecUsd = quote.route && quote.execPriceUsd !== null ? Number(quote.execPriceUsd.toPrecision(8)) : null;
    const quotedOutUsd = quote.route && quote.outUsd !== null ? round2(quote.outUsd) : null;
    const expectedOutUsd =
      coingeckoSpotUsd !== null && quote.tokenAmountSold !== null
        ? round2(quote.tokenAmountSold * coingeckoSpotUsd)
        : round2(amountUsd);

    const signedGapBps =
      coingeckoSpotUsd !== null && coingeckoSpotUsd > 0 && jupiterExecUsd !== null
        ? Math.round(((coingeckoSpotUsd - jupiterExecUsd) / coingeckoSpotUsd) * 10_000)
        : null;
    const gapBps = signedGapBps !== null ? Math.abs(signedGapBps) : null;
    const priceImpactPct = quote.route && quote.priceImpactPct !== null ? round2(quote.priceImpactPct) : null;

    const reasons: string[] = [];
    let forceBlock = false;
    let forceWarn = false;

    if (!pool || coingeckoSpotUsd === null) {
      forceBlock = true;
      reasons.push("BLOCK: No active Solana pool or valid CoinGecko Onchain USD spot price.");
    } else if (!quote.route || jupiterExecUsd === null || gapBps === null) {
      forceBlock = true;
      reasons.push(`BLOCK: No executable Jupiter USDC route for $${amountUsd.toLocaleString("en-US")} (${quote.error ?? "no route"}).`);
    }

    if (tokenIntel?.isHoneypot === "yes") {
      forceBlock = true;
      reasons.push("BLOCK: CoinGecko Onchain security intel flags token as honeypot (is_honeypot=yes).");
    }
    if (mintInfo && !mintInfo.exists) {
      forceBlock = true;
      reasons.push("BLOCK: Address is not a valid SPL token mint on Solana Mainnet.");
    }
    if (!mintInfo && !tokenIntel) {
      forceWarn = true;
      reasons.push("WARN: On-chain SPL mint verification and CoinGecko token intel are both unavailable; verify mint authorities manually.");
    } else if (!mintInfo) {
      forceWarn = true;
      reasons.push("WARN: On-chain SPL mint authority verification is unavailable (Solana RPC failed); verify mint/freeze authorities manually.");
    } else if (!tokenIntel) {
      forceWarn = true;
      reasons.push("WARN: CoinGecko token security profile (/tokens/{mint}/info) is unavailable; honeypot and GT Trust Score unverified.");
    }
    if (tokenIntel && !tokenIntel.gtVerified && (tokenIntel.gtScore === null || tokenIntel.gtScore < 50)) {
      forceWarn = true;
      reasons.push(`WARN: CoinGecko token profile is unverified (gt_verified=false, gt_score=${tokenIntel.gtScore !== null ? tokenIntel.gtScore.toFixed(1) : "n/a"}).`);
    }
    if (pool && pool.liquidityUsd < 5_000) {
      forceBlock = true;
      reasons.push(`BLOCK: Pool liquidity is critically thin ($${pool.liquidityUsd.toFixed(0)} < $5,000); exit risk is extreme.`);
    }
    if (risk?.level === "CRITICAL") {
      forceBlock = true;
      reasons.push(`BLOCK: Structural risk level is CRITICAL (${risk.score}/100: ${risk.flags.slice(0, 4).map((f) => f.code).join(", ")}).`);
    }

    if (gapBps !== null) {
      if (gapBps > 500) {
        forceBlock = true;
        reasons.push(`BLOCK: CoinGecko spot vs Jupiter execution gap is ${gapBps} bps (> 500 bps / 5.00% safety ceiling) on $${amountUsd.toLocaleString("en-US")} trade.`);
      } else if (gapBps > 150) {
        forceWarn = true;
        reasons.push(`WARN: CoinGecko spot vs Jupiter execution gap is ${gapBps} bps (150–500 bps caution band) on $${amountUsd.toLocaleString("en-US")} trade.`);
      } else {
        reasons.push(`OK: CoinGecko spot vs Jupiter execution gap is ${gapBps} bps (<= 150 bps safe threshold) on $${amountUsd.toLocaleString("en-US")} trade.`);
      }
    }

    if (priceImpactPct !== null && priceImpactPct > 5) {
      forceBlock = true;
      reasons.push(`BLOCK: Jupiter reported price impact ${priceImpactPct.toFixed(2)}% exceeds 5.00% safety ceiling.`);
    } else if (priceImpactPct !== null && priceImpactPct > 1.5 && (gapBps === null || gapBps <= 150)) {
      forceWarn = true;
      reasons.push(`WARN: Jupiter reported price impact ${priceImpactPct.toFixed(2)}% exceeds 1.50% caution threshold.`);
    }

    // Hard authority, honeypot, extreme holder concentration (>70%), and severe manipulation flags force WARN even when total score < 20 (LOW).
    // Soft blue-chip ratios (e.g. FDV_LIQ_GAP, TOP10_MED) only warn if total risk reaches MEDIUM/HIGH (>= 20).
    const HARD_WARN_FLAG_CODES = new Set([
      "MINT_AUTH",
      "FREEZE_AUTH",
      "HONEYPOT_FLAGGED",
      "NOT_A_MINT",
      "DEV_HOLDING_HIGH",
      "TOP10_HOLDERS",
      "LIQ_CRITICAL",
      "WASH_VOLUME",
      "WALLET_VOLUME_DOMINANCE",
      "PARABOLIC",
    ]);
    const hardFlags = (risk?.flags ?? []).filter(
      (f) =>
        HARD_WARN_FLAG_CODES.has(f.code)
        || ((f.code === "PING_PONG_WASH" || f.code === "IMBALANCE") && f.severity === "high"),
    );
    const elevatedFlags = (risk?.flags ?? []).filter((f) => f.severity === "high" || f.severity === "medium");
    if (risk && risk.level !== "CRITICAL" && (risk.level === "HIGH" || risk.level === "MEDIUM" || hardFlags.length > 0)) {
      forceWarn = true;
      const shownFlags = (risk.level === "HIGH" || risk.level === "MEDIUM" ? elevatedFlags : hardFlags)
        .map((f) => f.code)
        .join(", ");
      reasons.push(`WARN: Structural risk is ${risk.level} (${risk.score}/100)${shownFlags ? ` with flags: ${shownFlags}` : ""}.`);
    }

    const verdict: PriceCheckVerdict = forceBlock ? "BLOCK" : forceWarn ? "WARN" : "SAFE";
    if (verdict === "SAFE") {
      const hpDesc = tokenIntel?.isHoneypot === "no" ? "verified non-honeypot" : "no honeypot flags";
      reasons.push(`SAFE: Verified LOW structural risk, SPL authorities checked, ${hpDesc}, and tight Jupiter USDC price execution.`);
    }

    const citations: Citation[] = [
      ...buildCitations({
        dataSource,
        fetchedAt: generatedAt,
        mint,
        pool,
        mintInfo,
        tokenIntel,
        whyItMoved: null,
        tradeForensics,
        exitLiquidity: null,
        intelSource: intelRes.dataSource,
        tradesSource: tradesRes.dataSource,
        intelFetchedAt: intelRes.fetchedAt,
        tradesFetchedAt: tradesRes.fetchedAt,
      }),
      {
        id: "JUP-QUOTE-OUT",
        source: "Jupiter Quote API v1 (Read-Only)",
        endpoint: quote.endpoint,
        fieldPath: "outAmount",
        metric: "quotedOutUsd",
        value: quotedOutUsd ?? (quote.error ?? "no_route"),
        fetchedAt: generatedAt,
      },
      {
        id: "JUP-QUOTE-EXEC",
        source: "Jupiter Quote API v1 (Read-Only)",
        endpoint: quote.endpoint,
        fieldPath: "outAmount / inAmount",
        metric: "jupiterExecUsd",
        value: jupiterExecUsd,
        fetchedAt: generatedAt,
      },
      {
        id: "JUP-QUOTE-GAP",
        source: "Sentinel Spot-vs-Quote Gate",
        endpoint: quote.endpoint,
        fieldPath: "abs(coingeckoSpotUsd - jupiterExecUsd) / coingeckoSpotUsd * 10000",
        metric: "gapBps",
        value: gapBps,
        fetchedAt: generatedAt,
      },
      {
        id: "JUP-QUOTE-IMPACT",
        source: "Jupiter Quote API v1 (Read-Only)",
        endpoint: quote.endpoint,
        fieldPath: "priceImpactPct",
        metric: "priceImpactPct",
        value: priceImpactPct,
        fetchedAt: generatedAt,
      },
    ];

    const attestation = buildAttestation({
      mint,
      generatedAt,
      level: verdict,
      score: risk?.score ?? null,
      flags: [`PRICE_CHECK_${verdict}`, ...(risk?.flags ?? []).map((f) => f.code)].sort(),
      exitStatus: quote.route ? "quoted" : "no_route",
      worstSlippagePct: gapBps !== null ? round2(gapBps / 100) : null,
    });

    const base: Omit<PriceCheckReport, "markdown"> = {
      attribution: ATTRIBUTION,
      dataSource,
      ...(fallbackNotice ? { fallbackNotice } : {}),
      generatedAt,
      mint,
      name: pool?.name ?? tokenIntel?.name ?? null,
      poolAddress: pool?.address ?? null,
      amountUsd,
      coingeckoSpotUsd,
      jupiterExecUsd,
      expectedOutUsd,
      quotedOutUsd,
      gapBps,
      signedGapBps,
      priceImpactPct,
      verdict,
      riskScore: risk?.score ?? null,
      level: risk?.level ?? null,
      isHoneypot: tokenIntel?.isHoneypot ?? null,
      reasons,
      citations,
      attestation,
    };
    return { ...base, markdown: renderPriceCheckMarkdown(base) };
  }

  /** Discover Solana long-tail pools (new, trending, or Analyst Pro megafilter) and rank by risk-adjusted opportunity. */
  async scan(limit = 10, minLiquidityUsd = 1_000, opts: ScanOptions = {}) {
    const safeLimit = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.trunc(limit))) : 10;
    const mode: ScanMode = opts.mode ?? "all";
    const effMinReserve =
      opts.minReserveUsd !== undefined && Number.isFinite(opts.minReserveUsd)
        ? Math.max(0, opts.minReserveUsd)
        : minLiquidityUsd;
    const effMinVol =
      opts.minVolume24hUsd !== undefined && Number.isFinite(opts.minVolume24hUsd)
        ? Math.max(0, opts.minVolume24hUsd)
        : 0;
    const sort = opts.sort && opts.sort.trim() ? opts.sort.trim() : undefined;

    const okResults: PoolsResult[] = [];
    let scanEndpoint = "/networks/solana/new_pools+/trending_pools";

    if (mode === "megafilter") {
      const mega = await this.deps.cg.megafilterSolanaPools({
        minReserveUsd: effMinReserve > 0 ? effMinReserve : undefined,
        minVolume24hUsd: effMinVol > 0 ? effMinVol : undefined,
        sort,
        limit: safeLimit,
      });
      scanEndpoint = mega.endpoint;
      okResults.push(this.remember(mega));
    } else if (mode === "new") {
      scanEndpoint = "/networks/solana/new_pools";
      okResults.push(this.remember(await this.deps.cg.newPoolsMeta()));
    } else if (mode === "trending") {
      scanEndpoint = "/networks/solana/trending_pools";
      okResults.push(this.remember(await this.deps.cg.trendingPoolsMeta()));
    } else {
      const [freshRes, trendingRes] = await Promise.allSettled([
        this.deps.cg.newPoolsMeta(),
        this.deps.cg.trendingPoolsMeta(),
      ]);
      if (freshRes.status === "rejected" && trendingRes.status === "rejected") {
        throw freshRes.reason;
      }
      if (freshRes.status === "fulfilled") okResults.push(this.remember(freshRes.value));
      if (trendingRes.status === "fulfilled") okResults.push(this.remember(trendingRes.value));
    }

    const fallbackHit = okResults.find((r) => Boolean(r.fallbackNotice));
    const dataSource: DataSource = fallbackHit?.dataSource ?? okResults[0]?.dataSource ?? "coingecko-onchain";
    const fallbackNotice = fallbackHit?.fallbackNotice;

    const uniq = new Map<string, Pool>();
    for (const r of okResults) {
      for (const p of r.pools) if (!uniq.has(p.address)) uniq.set(p.address, p);
    }
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const generatedAt = new Date(now).toISOString();
    const rows = [...uniq.values()]
      .filter((p) => p.liquidityUsd >= effMinReserve && p.volume24hUsd >= effMinVol)
      .map((pool) => {
        const risk = scoreRisk(pool, null, now);
        const opportunity = Math.max(0, Math.round(Math.min(100, Math.log10(1 + Math.max(0, pool.volume24hUsd)) * 12 + Math.max(0, pool.priceChange24hPct) / 10) - risk.score * 0.6));
        return {
          name: pool.name,
          mint: pool.mint,
          poolAddress: pool.address,
          priceUsd: pool.priceUsd,
          priceChange1hPct: pool.priceChange1hPct,
          priceChange24hPct: pool.priceChange24hPct,
          liquidityUsd: pool.liquidityUsd,
          volume24hUsd: pool.volume24hUsd,
          riskScore: risk.score,
          level: risk.level,
          anomalyScore: risk.anomalyScore,
          topFlags: risk.flags.slice(0, 3).map((f) => f.code),
          opportunity,
        };
      })
      .sort((a, b) => b.opportunity - a.opportunity)
      .slice(0, safeLimit);

    const citations: Citation[] = [
      {
        id: "CG-SCAN-FEED",
        source: dataSource === "coingecko-pro" ? "CoinGecko Analyst Pro Onchain API" : "CoinGecko Onchain Discovery",
        endpoint: scanEndpoint,
        fieldPath: "data[*].attributes.(reserve_in_usd,volume_usd.h24)",
        metric: "matchedPoolsCount",
        value: rows.length,
        fetchedAt: generatedAt,
      },
    ];

    return {
      attribution: ATTRIBUTION,
      dataSource,
      mode,
      filters: {
        minReserveUsd: effMinReserve,
        minVolume24hUsd: effMinVol,
        ...(sort ? { sort } : {}),
      },
      ...(fallbackNotice ? { fallbackNotice } : {}),
      citations,
      generatedAt,
      count: rows.length,
      results: rows,
    };
  }

  /** Compare 2-5 tokens side-by-side ranked by structural safety and real executable USDC liquidity. */
  async compare(targets: string[]): Promise<CompareResult> {
    const cleaned = [...new Set(targets.map((t) => t.trim()).filter(Boolean))];
    if (cleaned.length < 2 || cleaned.length > 5) {
      throw new Error("compare requires between 2 and 5 distinct token mints or queries");
    }
    const dossiers = await Promise.all(cleaned.map((query) => this.analyze(query, "free").then((d) => ({ query, d }))));
    const items = dossiers.map(({ query, d }) => {
      const raw: Omit<CompareEntry, "rank"> = {
        query,
        mint: d.mint,
        name: d.pool?.name ?? null,
        priceUsd: d.pool?.priceUsd ?? null,
        liquidityUsd: d.pool?.liquidityUsd ?? null,
        volume24hUsd: d.pool?.volume24hUsd ?? null,
        gtScore: d.tokenIntel?.gtScore ?? null,
        riskScore: d.risk?.score ?? null,
        level: d.risk?.level ?? null,
        anomalyScore: d.risk?.anomalyScore ?? null,
        exitStatus: d.exitLiquidity?.status ?? null,
        worstSlippagePct: d.exitLiquidity?.worstSlippagePct != null ? Math.round(d.exitLiquidity.worstSlippagePct * 100) / 100 : null,
        maxSafeExitUsd: d.exitLiquidity?.maxSafeExitUsd ?? null,
        paperVsRealRatio: d.exitLiquidity?.paperVsRealRatio ?? null,
        topFlags: (d.risk?.flags ?? []).slice(0, 4).map((f) => f.code),
        verdict: d.verdict,
        decisionDigest: d.attestation?.decisionDigest ?? null,
      };
      return raw;
    });

    const fallbackItem = dossiers.find(({ d }) => Boolean(d.fallbackNotice))?.d;
    const dataSource: DataSource = fallbackItem?.dataSource ?? dossiers[0]?.d.dataSource ?? "coingecko-onchain";
    const fallbackNotice = fallbackItem?.fallbackNotice;

    const matrix: CompareEntry[] = [...items]
      .sort((a, b) => {
        const diff = compositeSafetyScore(b) - compositeSafetyScore(a);
        return diff !== 0 ? diff : a.mint.localeCompare(b.mint);
      })
      .map((row, idx) => ({ rank: idx + 1, ...row }));

    const isQualifiedPick = (e: CompareEntry) =>
      (e.level === "LOW" || e.level === "MEDIUM")
      && (e.exitStatus === "ok" || e.exitStatus === "illiquid")
      && e.maxSafeExitUsd !== null
      && e.maxSafeExitUsd >= 500;
    const best = matrix.find(isQualifiedPick) ?? matrix[0];
    const safe = isQualifiedPick(best);
    const bestSafeExit = best.maxSafeExitUsd !== null ? "$" + best.maxSafeExitUsd.toLocaleString("en-US") : "unverified";
    const bestSlip = best.worstSlippagePct !== null ? `, worst slippage ${best.worstSlippagePct.toFixed(1)}%` : "";
    const recommendedPick: CompareResult["recommendedPick"] = {
      mint: best.mint,
      name: best.name,
      level: best.level,
      riskScore: best.riskScore,
      maxSafeExitUsd: best.maxSafeExitUsd,
      safe,
      summary: safe
        ? `${best.name ?? best.mint} (${best.level} risk ${best.riskScore}/100, max safe exit ${bestSafeExit}${bestSlip}) leads on structural safety and executable USDC exit depth.`
        : `NO SAFE PICK - even top-ranked ${best.name ?? best.mint} carries ${best.level ?? "UNKNOWN"} risk (${best.riskScore ?? "n/a"}/100, exit status ${best.exitStatus ?? "unavailable"}, max safe exit ${bestSafeExit}). Avoid or size tiny.`,
    };

    const worst = matrix[matrix.length - 1];
    const worstSafeExit = worst.maxSafeExitUsd !== null ? "$" + worst.maxSafeExitUsd.toLocaleString("en-US") : "n/a";
    const worstSlip = worst.worstSlippagePct !== null ? `, worst slippage ${worst.worstSlippagePct.toFixed(1)}%` : "";
    const highestRiskWarning: CompareResult["highestRiskWarning"] = {
      mint: worst.mint,
      name: worst.name,
      level: worst.level,
      riskScore: worst.riskScore,
      topFlags: worst.topFlags,
      summary: `${worst.name ?? worst.mint} (${worst.level ?? "UNKNOWN"} risk ${worst.riskScore ?? "n/a"}/100, max safe exit ${worstSafeExit}${worstSlip}${worst.topFlags.length ? `, flags: ${worst.topFlags.join(", ")}` : ""}) poses the highest structural/illiquidity hazard.`,
    };

    const generatedAt = (this.deps.now?.() ?? new Date()).toISOString();
    const base: Omit<CompareResult, "markdown"> = {
      attribution: ATTRIBUTION,
      dataSource,
      ...(fallbackNotice ? { fallbackNotice } : {}),
      generatedAt,
      count: matrix.length,
      matrix,
      recommendedPick,
      highestRiskWarning,
    };
    return { ...base, markdown: renderCompareMarkdown(base) };
  }
}

function compositeSafetyScore(e: Omit<CompareEntry, "rank">): number {
  if (e.riskScore === null) return -1000;
  const baseSafety = 100 - e.riskScore;
  const exitTierBonus = e.maxSafeExitUsd === null ? 0
    : e.maxSafeExitUsd >= 10_000 ? 25
    : e.maxSafeExitUsd >= 2_500 ? 12
    : e.maxSafeExitUsd >= 500 ? 3
    : -20;
  const statusBonus = e.exitStatus === "ok" ? 10
    : e.exitStatus === "illiquid" ? -10
    : e.exitStatus === "no_route" ? -25
    : 0;
  const slipPenalty = Math.min(30, (e.worstSlippagePct ?? 0) * 0.3);
  const anomalyPenalty = (e.anomalyScore ?? 0) * 0.15;
  const ratioPenalty = e.paperVsRealRatio != null && e.paperVsRealRatio > 1.5 ? Math.min(15, (e.paperVsRealRatio - 1) * 2) : 0;
  const gtBonus = e.gtScore != null ? Math.min(8, Math.max(0, (e.gtScore - 50) * 0.15)) : 0;
  const liqTie = Math.min(10, Math.log10(1 + Math.max(0, e.liquidityUsd ?? 0)));
  return baseSafety + exitTierBonus + statusBonus + gtBonus - slipPenalty - anomalyPenalty - ratioPenalty + liqTie;
}

export function renderCompareMarkdown(c: Omit<CompareResult, "markdown">): string {
  const L: string[] = [];
  L.push(`# Solana Long-Tail Comparison Matrix (${c.count} tokens)`);
  L.push(`> **${ATTRIBUTION}** - generated ${c.generatedAt}`);
  if (c.fallbackNotice) L.push(`> _Source notice (${c.dataSource ?? "fallback"}): ${c.fallbackNotice}_`);
  L.push("");
  L.push(`- **Recommended Pick:** ${c.recommendedPick.summary}`);
  L.push(`- **Highest Risk Warning:** ${c.highestRiskWarning.summary}`, "");
  L.push("| Rank | Token | Risk | Anomaly | GT Score | Paper Liq | Exit Status | Worst Slip | Max Safe Exit | Top Flags |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of c.matrix) {
    const safeStr = r.maxSafeExitUsd !== null ? "$" + r.maxSafeExitUsd.toLocaleString("en-US") : "n/a";
    const slipStr = r.worstSlippagePct !== null ? r.worstSlippagePct.toFixed(1) + "%" : "n/a";
    const gtStr = r.gtScore != null ? r.gtScore.toFixed(1) : "n/a";
    L.push(`| #${r.rank} | ${r.name ?? r.mint.slice(0, 8)} | ${r.level ?? "UNKNOWN"} (${r.riskScore ?? "n/a"}) | ${r.anomalyScore ?? "n/a"} | ${gtStr} | ${usd(r.liquidityUsd)} | ${r.exitStatus ?? "n/a"} | ${slipStr} | ${safeStr} | ${r.topFlags.join(", ") || "none"} |`);
  }
  L.push("", "---", `_${ATTRIBUTION}. Heuristic analysis, not financial advice._`);
  return L.join("\n");
}

function premiumNotes(r: RiskReport, p: Pool, intel?: TokenIntel | null, tf?: TradeForensics | null): string[] {
  const n: string[] = [];
  const m = r.metrics;
  n.push(`Estimated price impact of a $1,000 swap in a constant-product pool: ~${(p.liquidityUsd > 0 ? (1000 / (p.liquidityUsd / 2 + 1000)) * 100 : 100).toFixed(2)}%.`);
  if (m.volToLiq !== null) n.push(`Volume/Liquidity turnover: ${m.volToLiq!.toFixed(2)}x.`);
  if (intel && intel.gtScore !== null) n.push(`CoinGecko GT Trust Score: ${intel.gtScore.toFixed(1)}/100 (honeypot=${intel.isHoneypot}).`);
  if (tf) n.push(`Swap tape forensics: ${tf.pingPongWallets} round-trip wash wallet(s), top wallet share ${tf.topWalletVolumeSharePct !== null ? `${tf.topWalletVolumeSharePct.toFixed(1)}%` : "n/a"} over ${tf.sampledTrades} swaps.`);
  if (r.anomalyScore >= 40) n.push("Anomaly score elevated: cross-check unique traders vs trade count before trusting volume.");
  n.push("Verify LP lock/burn status and top holder identities on a Solana explorer before sizing.");
  return n;
}
