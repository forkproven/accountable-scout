/**
 * The screening pipeline: payloads in -> gates -> score -> decision ->
 * ledger record with scheduled re-checks. Pure functions over the
 * normalised model, so the whole pipeline is unit-testable on fixtures.
 */
import { randomUUID } from "node:crypto";
import type {
  EarlyBuyerStats,
  Evaluation,
  EvaluationRecord,
  PoolSnapshot,
  RecheckRecord,
  TokenInfo,
  Trade,
} from "./types.js";
import type { ScoutConfig } from "./config.js";
import { runAllGates, type GateContext } from "./gates.js";
import { computeScore } from "./scoring.js";
import { gradeAlert, gradeReject, isSampledReject, RECHECK_H1_MS, RECHECK_H24_MS } from "./ledger.js";
import type { RugCheckReport } from "./rugcheck.js";

/**
 * Early-window buyer statistics from the pool's trade list.
 * The window is the creation block / first minute after pool creation
 * (ILMU.md S8/S9). `top3EarlyBuyShare` is the early-concentration proxy
 * used by the bundle variance modifier — a concentration measure, labelled
 * as such, not a bundler detector.
 */
export function computeEarlyBuyerStats(
  trades: Trade[],
  poolCreatedAt: string | null,
  windowMs = 60_000,
): EarlyBuyerStats | null {
  if (!poolCreatedAt) return null;
  const t0 = Date.parse(poolCreatedAt);
  if (!Number.isFinite(t0)) return null;
  const early = trades.filter((t) => {
    if (t.kind !== "buy" || !t.blockTimestamp || !t.fromAddress) return false;
    const ts = Date.parse(t.blockTimestamp);
    return Number.isFinite(ts) && ts >= t0 && ts <= t0 + windowMs;
  });
  if (early.length === 0) {
    return { distinctEarlyBuyers: 0, top3EarlyBuyShare: null, earlyBuyVolumeUsd: 0, tradesConsidered: 0 };
  }
  const byBuyer = new Map<string, number>();
  let total = 0;
  for (const t of early) {
    const v = t.volumeInUsd ?? 0;
    byBuyer.set(t.fromAddress!, (byBuyer.get(t.fromAddress!) ?? 0) + v);
    total += v;
  }
  const sorted = [...byBuyer.values()].sort((a, b) => b - a);
  const top3 = sorted.slice(0, 3).reduce((s, v) => s + v, 0);
  return {
    distinctEarlyBuyers: byBuyer.size,
    top3EarlyBuyShare: total > 0 ? top3 / total : null,
    earlyBuyVolumeUsd: total,
    tradesConsidered: early.length,
  };
}

export interface ScreenInput {
  pool: PoolSnapshot;
  token: TokenInfo | null;
  trades?: Trade[];
  rugcheck?: RugCheckReport | null;
  megafilter?: GateContext["megafilter"];
  trendingPoolAddresses?: Set<string>;
  sourceHashes?: Record<string, string>;
  now?: Date;
}

export function evaluatePool(input: ScreenInput, config: ScoutConfig): Evaluation {
  const now = input.now ?? new Date();
  const earlyBuyers = input.trades
    ? computeEarlyBuyerStats(input.trades, input.pool.poolCreatedAt)
    : null;
  const gates = runAllGates({
    pool: input.pool,
    token: input.token,
    megafilter: input.megafilter ?? { noHoneypot: null, goodGtScore: null },
    rugcheck: input.rugcheck ?? null,
    config,
    now,
  });
  const gatesPassed = gates.every((g) => g.pass);
  const score = gatesPassed
    ? computeScore({
        pool: input.pool,
        token: input.token,
        resolvedLockedPct: input.pool.lockedLiquidityPercentage ?? input.rugcheck?.lpLockedPct ?? null,
        resolvedTop10Pct: input.token?.top10SharePct ?? input.rugcheck?.top10SharePct ?? null,
        earlyBuyers,
        trending: input.trendingPoolAddresses?.has(input.pool.poolAddress) ?? false,
        holderGrowthPct: null, // screen-time: growth is a re-grade input (ILMU.md §3.2)
      })
    : null;
  const decision = gatesPassed && score !== null && score.total >= config.alertThreshold ? "alert" : "reject";
  return {
    id: randomUUID(),
    evaluatedAt: now.toISOString(),
    network: "solana",
    pool: input.pool,
    token: input.token,
    gates,
    gatesPassed,
    score,
    decision,
    alertThreshold: config.alertThreshold,
    sourceHashes: input.sourceHashes ?? {},
    earlyBuyers,
  };
}

/**
 * Build the ledger record for an evaluation: grading baseline = the values
 * recorded at decision time (GRADING.md), re-checks scheduled at +1h/+24h.
 * Alerts always get both re-checks; rejections get a +24h re-check only
 * when deterministically sampled for the rugs-caught cohort.
 */
export function buildEvaluationRecord(ev: Evaluation, config: ScoutConfig): EvaluationRecord {
  const t0 = Date.parse(ev.evaluatedAt);
  const rechecks: EvaluationRecord["rechecks"] = [];
  if (ev.decision === "alert") {
    rechecks.push(
      { horizon: "+1h", dueAt: new Date(t0 + RECHECK_H1_MS).toISOString(), done: false },
      { horizon: "+24h", dueAt: new Date(t0 + RECHECK_H24_MS).toISOString(), done: false },
    );
  }
  const rejectSampled = ev.decision === "reject" && isSampledReject(ev.id, config.rejectSamplePct);
  if (rejectSampled) {
    rechecks.push({ horizon: "+24h", dueAt: new Date(t0 + RECHECK_H24_MS).toISOString(), done: false });
  }
  return {
    kind: "evaluation",
    evaluation: ev,
    baseline: { priceUsd: ev.pool.priceUsd, reserveInUsd: ev.pool.reserveInUsd },
    rechecks,
    rejectSampled,
  };
}

/** Produce the RecheckRecord for one due re-check, given the fresh pool snapshot. */
export function buildRecheckRecord(
  record: EvaluationRecord,
  horizon: "+1h" | "+24h",
  freshPool: PoolSnapshot,
  now: Date,
): RecheckRecord {
  const grade =
    horizon === "+24h"
      ? record.evaluation.decision === "alert"
        ? gradeAlert(record.baseline, freshPool.priceUsd, freshPool.reserveInUsd)
        : gradeReject(record.baseline, freshPool.reserveInUsd)
      : null; // +1h is a snapshot, grades are assigned at +24h (GRADING.md)
  return {
    kind: "recheck",
    evaluationId: record.evaluation.id,
    horizon,
    checkedAt: now.toISOString(),
    priceUsd: freshPool.priceUsd,
    reserveInUsd: freshPool.reserveInUsd,
    grade,
  };
}
