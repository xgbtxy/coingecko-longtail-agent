import { createHash } from "node:crypto";
import type { Attestation } from "./types.js";

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** Canonical JSON: keys sorted recursively so the digest is deterministic. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  return JSON.stringify(v ?? null);
}

export interface DecisionInput {
  mint: string; generatedAt: string; level: string | null; score: number | null;
  flags: string[]; exitStatus: string | null; worstSlippagePct: number | null;
}

export function decisionDigest(d: DecisionInput): string {
  return createHash("sha256").update(canonicalJson(d)).digest("hex");
}

/**
 * Builds an UNSIGNED Solana Memo v2 instruction. The agent holds no keys;
 * any wallet can add it to a transaction to anchor the audit on-chain.
 * keys is empty (no signer required by the Memo program).
 */
export function buildAttestation(d: DecisionInput): Attestation {
  const digestSha256 = decisionDigest(d);
  const dataUtf8 = `cg-longtail-agent:v1:${d.mint}:${d.level ?? "UNKNOWN"}:${digestSha256}`;
  return {
    decision: d, decisionDigest: digestSha256,
    instruction: { programId: MEMO_PROGRAM_ID, keys: [], dataUtf8, digestSha256 },
  };
}
