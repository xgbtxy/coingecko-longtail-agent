import { ATTRIBUTION, type CompareEntry, type CompareResult, type DataSource, type ExitLiquidity, type Dossier, type MintInfo, type Pool, type RiskReport } from "./types.js";
import { CoinGeckoClient, type PoolsResult } from "./coingecko.js";
import { KNOWN_SOLANA_DECIMALS } from "./dexscreener.js";
import { SolanaRpc, isSolanaAddress } from "./solana.js";
import { scoreRisk } from "./risk.js";
import { JupiterClient, SELL_SIZES_USD, exitFlag } from "./jupiter.js";
import { buildAttestation } from "./memo.js";

const usd = (n: number | null) => (n === null || !Number.isFinite(n) ? "n/a" : n === 0 ? "$0" : n >= 1 ? "$" + Math.round(n).toLocaleString("en-US") : "$" + n.toPrecision(3));

export function verdictFor(r: RiskReport): string {
  if (r.level === "CRITICAL") return "AVOID - multiple severe red flags (rug / manipulation profile).";
  if (r.level === "HIGH") return "HIGH RISK - only trade with money you can lose; verify holders & authorities manually.";
  if (r.level === "MEDIUM") return "CAUTION - some structural weaknesses; size positions small.";
  return "LOWER RISK - no major structural red flags detected (not financial advice).";
}

export function renderMarkdown(d: Omit<Dossier, "markdown">): string {
  const L: string[] = [];
  L.push(`# Solana Long-Tail Dossier: ${d.pool?.name ?? d.mint}`);
  L.push(`> **${ATTRIBUTION}** - generated ${d.generatedAt} (${d.mode})`);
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
  if (d.attestation) {
    const a = d.attestation;
    L.push("## Verifiable attestation (unsigned Solana Memo v2)", `- Decision digest (sha256): \`${a.decisionDigest}\``, `- Program: \`${a.instruction.programId}\` | memo: \`${a.instruction.dataUtf8}\``, "- Agent holds no keys; add this instruction to your own transaction to anchor the audit on-chain.", "");
  }
  L.push("---", `_${ATTRIBUTION}. Heuristic analysis, not financial advice._`);
  return L.join("\n");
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
    const topMint = found.pools[0].mint;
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
    let mintInfo: MintInfo | null = null;
    try { mintInfo = await this.deps.rpc.getMintInfo(mint); } catch { mintInfo = null; }
    const generatedAt = (this.deps.now?.() ?? new Date()).toISOString();
    let risk = pool ? scoreRisk(pool, mintInfo, Date.parse(generatedAt)) : null;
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
    const attestation = buildAttestation({ mint, generatedAt, level: risk?.level ?? null, score: risk?.score ?? null, flags: (risk?.flags ?? []).map((x) => x.code).sort(), exitStatus: exitLiquidity?.status ?? null, worstSlippagePct: exitLiquidity?.worstSlippagePct != null ? Math.round(exitLiquidity.worstSlippagePct * 100) / 100 : null });
    const base: Omit<Dossier, "markdown"> = {
      attribution: ATTRIBUTION,
      dataSource,
      ...(fallbackNotice ? { fallbackNotice } : {}),
      generatedAt,
      mode,
      mint,
      pool,
      mintInfo,
      risk,
      exitLiquidity,
      attestation,
      verdict: risk ? verdictFor(risk) : "UNKNOWN - token has no indexed Solana pool; treat as untradeable/unverified.",
      ...(mode === "premium" && pool ? {
        premium: {
          otherPools: pools.filter((p) => p !== pool),
          notes: premiumNotes(risk!, pool),
        },
      } : {}),
    };
    return { ...base, markdown: renderMarkdown(base) };
  }

  /** Discover new + trending long-tail pools and rank by risk-adjusted opportunity. */
  async scan(limit = 10, minLiquidityUsd = 1_000) {
    const safeLimit = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.trunc(limit))) : 10;
    const [freshRes, trendingRes] = await Promise.allSettled([
      this.deps.cg.newPoolsMeta(),
      this.deps.cg.trendingPoolsMeta(),
    ]);
    if (freshRes.status === "rejected" && trendingRes.status === "rejected") {
      throw freshRes.reason;
    }
    const okResults: PoolsResult[] = [];
    if (freshRes.status === "fulfilled") okResults.push(this.remember(freshRes.value));
    if (trendingRes.status === "fulfilled") okResults.push(this.remember(trendingRes.value));

    const fallbackHit = okResults.find((r) => Boolean(r.fallbackNotice));
    const dataSource: DataSource = fallbackHit?.dataSource ?? okResults[0]?.dataSource ?? "coingecko-onchain";
    const fallbackNotice = fallbackHit?.fallbackNotice;

    const uniq = new Map<string, Pool>();
    for (const r of okResults) {
      for (const p of r.pools) if (!uniq.has(p.address)) uniq.set(p.address, p);
    }
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const rows = [...uniq.values()].filter((p) => p.liquidityUsd >= minLiquidityUsd).map((pool) => {
      const risk = scoreRisk(pool, null, now);
      const opportunity = Math.max(0, Math.round(Math.min(100, Math.log10(1 + Math.max(0, pool.volume24hUsd)) * 12 + Math.max(0, pool.priceChange24hPct) / 10) - risk.score * 0.6));
      return { name: pool.name, mint: pool.mint, liquidityUsd: pool.liquidityUsd, volume24hUsd: pool.volume24hUsd, riskScore: risk.score, level: risk.level, anomalyScore: risk.anomalyScore, opportunity };
    }).sort((a, b) => b.opportunity - a.opportunity).slice(0, safeLimit);
    return {
      attribution: ATTRIBUTION,
      dataSource,
      ...(fallbackNotice ? { fallbackNotice } : {}),
      generatedAt: new Date(now).toISOString(),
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

    const best = matrix[0];
    const safe = (best.level === "LOW" || best.level === "MEDIUM")
      && best.exitStatus !== "no_route"
      && (best.maxSafeExitUsd === null || best.maxSafeExitUsd >= 500);
    const bestSafeExit = best.maxSafeExitUsd !== null ? "$" + best.maxSafeExitUsd.toLocaleString("en-US") : "n/a";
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
        : `NO SAFE PICK - even top-ranked ${best.name ?? best.mint} carries ${best.level ?? "UNKNOWN"} risk (${best.riskScore ?? "n/a"}/100, max safe exit ${bestSafeExit}). Avoid or size tiny.`,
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
  const liqTie = Math.min(10, Math.log10(1 + Math.max(0, e.liquidityUsd ?? 0)));
  return baseSafety + exitTierBonus + statusBonus - slipPenalty - anomalyPenalty - ratioPenalty + liqTie;
}

export function renderCompareMarkdown(c: Omit<CompareResult, "markdown">): string {
  const L: string[] = [];
  L.push(`# Solana Long-Tail Comparison Matrix (${c.count} tokens)`);
  L.push(`> **${ATTRIBUTION}** - generated ${c.generatedAt}`);
  if (c.fallbackNotice) L.push(`> _Source notice (${c.dataSource ?? "fallback"}): ${c.fallbackNotice}_`);
  L.push("");
  L.push(`- **Recommended Pick:** ${c.recommendedPick.summary}`);
  L.push(`- **Highest Risk Warning:** ${c.highestRiskWarning.summary}`, "");
  L.push("| Rank | Token | Risk | Anomaly | Paper Liq | Exit Status | Worst Slip | Max Safe Exit | Top Flags |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const r of c.matrix) {
    const safeStr = r.maxSafeExitUsd !== null ? "$" + r.maxSafeExitUsd.toLocaleString("en-US") : "n/a";
    const slipStr = r.worstSlippagePct !== null ? r.worstSlippagePct.toFixed(1) + "%" : "n/a";
    L.push(`| #${r.rank} | ${r.name ?? r.mint.slice(0, 8)} | ${r.level ?? "UNKNOWN"} (${r.riskScore ?? "n/a"}) | ${r.anomalyScore ?? "n/a"} | ${usd(r.liquidityUsd)} | ${r.exitStatus ?? "n/a"} | ${slipStr} | ${safeStr} | ${r.topFlags.join(", ") || "none"} |`);
  }
  L.push("", "---", `_${ATTRIBUTION}. Heuristic analysis, not financial advice._`);
  return L.join("\n");
}

function premiumNotes(r: RiskReport, p: Pool): string[] {
  const n: string[] = [];
  const m = r.metrics;
  n.push(`Estimated price impact of a $1,000 swap in a constant-product pool: ~${(p.liquidityUsd > 0 ? (1000 / (p.liquidityUsd / 2 + 1000)) * 100 : 100).toFixed(2)}%.`);
  if (m.volToLiq !== null) n.push(`Volume/Liquidity turnover: ${m.volToLiq!.toFixed(2)}x.`);
  if (r.anomalyScore >= 40) n.push("Anomaly score elevated: cross-check unique traders vs trade count before trusting volume.");
  n.push("Verify LP lock/burn status and top holder identities on a Solana explorer before sizing.");
  return n;
}
