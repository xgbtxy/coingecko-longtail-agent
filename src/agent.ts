import { ATTRIBUTION, type ExitLiquidity, type Dossier, type MintInfo, type Pool, type RiskReport } from "./types.js";
import { CoinGeckoClient } from "./coingecko.js";
import { SolanaRpc, isSolanaAddress } from "./solana.js";
import { scoreRisk } from "./risk.js";
import { JupiterClient, exitFlag } from "./jupiter.js";
import { buildAttestation } from "./memo.js";

const usd = (n: number | null) => (n === null ? "n/a" : n >= 1 ? "$" + Math.round(n).toLocaleString("en-US") : "$" + n.toPrecision(3));

export function verdictFor(r: RiskReport): string {
  if (r.level === "CRITICAL") return "AVOID - multiple severe red flags (rug / manipulation profile).";
  if (r.level === "HIGH") return "HIGH RISK - only trade with money you can lose; verify holders & authorities manually.";
  if (r.level === "MEDIUM") return "CAUTION - some structural weaknesses; size positions small.";
  return "LOWER RISK - no major structural red flags detected (not financial advice).";
}

export function renderMarkdown(d: Omit<Dossier, "markdown">): string {
  const L: string[] = [];
  L.push(`# Solana Long-Tail Dossier: ${d.pool?.name ?? d.mint}`);
  L.push(`> **${ATTRIBUTION}** - generated ${d.generatedAt} (${d.mode})`, "");
  L.push(`**Mint:** \`${d.mint}\``, "");
  if (d.risk) L.push(`## Verdict: ${d.risk.level} (risk ${d.risk.score}/100, anomaly ${d.risk.anomalyScore}/100)`, d.verdict, "");
  if (d.pool) {
    const p = d.pool;
    L.push("## Market", `- Price: ${usd(p.priceUsd)}`, `- FDV: ${usd(p.fdvUsd)} | Liquidity: ${usd(p.liquidityUsd)} | 24h Volume: ${usd(p.volume24hUsd)}`,
      `- 24h trades: ${p.buys24h} buys / ${p.sells24h} sells (${p.buyers24h} buyers, ${p.sellers24h} sellers)`,
      `- Price change: 1h ${p.priceChange1hPct}% | 24h ${p.priceChange24hPct}%`, "");
  } else L.push("## Market", "- No Solana pool found on CoinGecko Onchain for this token.", "");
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
    L.push("## Real exit liquidity (Jupiter quote simulation)", `- Status: ${x.status}${x.worstSlippagePct !== null ? ` | worst slippage ${x.worstSlippagePct.toFixed(1)}%` : ""}`);
    for (const p of x.probes) L.push(p.route ? `- Sell $${p.sellUsd} -> $${p.outUsd?.toFixed(2)} USDC (slippage ${p.slippagePct?.toFixed(2)}%)` : `- Sell $${p.sellUsd}: no quote (${p.error ?? "no route"})`);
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

export class Sentinel {
  constructor(private deps: AgentDeps) {}

  private seenPools = new Map<string, Pool[]>();

  private remember(pools: Pool[]) {
    for (const p of pools) {
      const list = this.seenPools.get(p.mint) ?? [];
      const i = list.findIndex((x) => x.address === p.address);
      if (i >= 0) list[i] = p; else list.push(p);
      this.seenPools.set(p.mint, list);
    }
    return pools;
  }

  private async resolve(target: string): Promise<{ mint: string; pools: Pool[] }> {
    const limited = (e: unknown) => /HTTP (401|403|429)/.test(e instanceof Error ? e.message : String(e));
    if (isSolanaAddress(target)) {
      let err: unknown;
      try {
        const pools = await this.deps.cg.tokenPools(target);
        if (pools.length) return { mint: target, pools: this.remember(pools) };
      } catch (e) { if (!limited(e)) throw e; err = e; }
      const cached = this.seenPools.get(target);
      if (cached?.length) return { mint: target, pools: cached };
      for (const fn of [() => this.deps.cg.newPools(), () => this.deps.cg.trendingPools()]) {
        try {
          const hit = this.remember(await fn()).filter((p) => p.mint === target);
          if (hit.length) return { mint: target, pools: this.seenPools.get(target)! };
        } catch (e) { if (!limited(e)) throw e; err ??= e; }
      }
      if (err) throw err;
      return { mint: target, pools: [] };
    }
    let found: Pool[];
    try { found = this.remember(await this.deps.cg.search(target)); } catch (e) {
      if (!limited(e)) throw e;
      const q = target.toLowerCase();
      found = [...this.seenPools.values()].flat().filter((p) => p.name.toLowerCase().includes(q));
      if (!found.length) throw e;
    }
    if (!found.length) throw new Error(`No Solana pool found for query "${target}"`);
    return this.resolve(found[0].mint);
  }

  async analyze(target: string, mode: "free" | "premium" = "free"): Promise<Dossier> {
    const { mint, pools } = await this.resolve(target);
    const pool = [...pools].sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0] ?? null;
    let mintInfo: MintInfo | null = null;
    try { mintInfo = await this.deps.rpc.getMintInfo(mint); } catch { mintInfo = null; }
    const generatedAt = (this.deps.now?.() ?? new Date()).toISOString();
    let risk = pool ? scoreRisk(pool, mintInfo, Date.parse(generatedAt)) : null;
    let exitLiquidity: ExitLiquidity | null = null;
    if (pool && risk && this.deps.jupiter) {
      try { exitLiquidity = await this.deps.jupiter.simulateExit(mint, mintInfo?.decimals ?? 6, pool.priceUsd); } catch { exitLiquidity = null; }
      const f = exitFlag(exitLiquidity);
      if (f) {
        const flags = [...risk.flags, f];
        const score = Math.min(100, risk.score + f.points);
        risk = { ...risk, flags, score, level: score >= 70 ? "CRITICAL" : score >= 45 ? "HIGH" : score >= 20 ? "MEDIUM" : "LOW" };
      }
    }
    const attestation = buildAttestation({ mint, generatedAt, level: risk?.level ?? null, score: risk?.score ?? null, flags: (risk?.flags ?? []).map((x) => x.code).sort(), exitStatus: exitLiquidity?.status ?? null, worstSlippagePct: exitLiquidity?.worstSlippagePct != null ? Math.round(exitLiquidity.worstSlippagePct * 100) / 100 : null });
    const base = {
      attribution: ATTRIBUTION, generatedAt, mode, mint, pool, mintInfo, risk, exitLiquidity, attestation,
      verdict: risk ? verdictFor(risk) : "UNKNOWN - token has no indexed Solana pool; treat as untradeable/unverified.",
    } as const;
    const full: Omit<Dossier, "markdown"> = { ...base, ...(mode === "premium" && pool ? {
      premium: {
        otherPools: pools.filter((p) => p !== pool),
        notes: premiumNotes(risk!, pool),
      } } : {}) };
    return { ...full, markdown: renderMarkdown(full) };
  }

  /** Discover new + trending long-tail pools and rank by risk-adjusted opportunity. */
  async scan(limit = 10, minLiquidityUsd = 1_000) {
    const [fresh, trending] = await Promise.all([this.deps.cg.newPools(), this.deps.cg.trendingPools()]);
    this.remember([...fresh, ...trending]);
    const uniq = new Map<string, Pool>();
    for (const p of [...fresh, ...trending]) if (!uniq.has(p.address)) uniq.set(p.address, p);
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const rows = [...uniq.values()].filter((p) => p.liquidityUsd >= minLiquidityUsd).map((pool) => {
      const risk = scoreRisk(pool, null, now);
      const opportunity = Math.max(0, Math.round(Math.min(100, Math.log10(1 + pool.volume24hUsd) * 12 + Math.max(0, pool.priceChange24hPct) / 10) - risk.score * 0.6));
      return { name: pool.name, mint: pool.mint, liquidityUsd: pool.liquidityUsd, volume24hUsd: pool.volume24hUsd, riskScore: risk.score, level: risk.level, anomalyScore: risk.anomalyScore, opportunity };
    }).sort((a, b) => b.opportunity - a.opportunity).slice(0, limit);
    return { attribution: ATTRIBUTION, generatedAt: new Date(now).toISOString(), count: rows.length, results: rows };
  }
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
