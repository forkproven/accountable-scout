/**
 * The alert ledger — an append-only JSONL store.
 *
 * Why JSONL: the ledger IS the public track record. Append-only lines are
 * crash-safe, diff-able, and auditable by anyone; a grade is a new line that
 * references an evaluation, never an edit to history. Derived state (which
 * re-checks are done, the stats) is computed from the lines, so the file is
 * the single source of truth.
 *
 * Grading follows GRADING.md exactly (definitions published before the
 * first alert; headline rates withheld until n >= 30).
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  EvaluationRecord,
  Grade,
  LedgerRecord,
  LedgerStats,
  RecheckRecord,
} from "./types.js";

export const RECHECK_H1_MS = 3_600_000;
export const RECHECK_H24_MS = 86_400_000;

/** The rug test from GRADING.md: reserve down >= 80% from baseline, or < $1,000. */
export function isRugged(
  baselineReserve: number | null,
  reserve: number | null,
): boolean {
  if (reserve === null) return false;
  if (reserve < 1_000) return true;
  if (baselineReserve !== null && baselineReserve > 0 && reserve <= 0.2 * baselineReserve) return true;
  return false;
}

/** Grade an ALERTED pool at +24h (GRADING.md definitions). */
export function gradeAlert(
  baseline: { priceUsd: number | null; reserveInUsd: number | null },
  priceUsd: number | null,
  reserveUsd: number | null,
): Grade {
  if (isRugged(baseline.reserveInUsd, reserveUsd)) return "MISS";
  if (
    baseline.reserveInUsd !== null &&
    reserveUsd !== null &&
    reserveUsd >= 0.5 * baseline.reserveInUsd &&
    baseline.priceUsd !== null &&
    priceUsd !== null &&
    priceUsd >= baseline.priceUsd
  ) {
    return "HIT";
  }
  return "FLAT";
}

/** Grade a sampled REJECTED pool at +24h (GRADING.md definitions). */
export function gradeReject(
  baseline: { priceUsd: number | null; reserveInUsd: number | null },
  reserveUsd: number | null,
): Grade {
  return isRugged(baseline.reserveInUsd, reserveUsd) ? "RUG-CAUGHT" : "FLAT";
}

/**
 * Deterministic reject sampling (GRADING.md): a rejection is in the
 * rug-caught sample when the first byte of sha256(evaluationId), mod 100,
 * is below the published percentage. Stable across runs and machines, so
 * the sample cannot be cherry-picked after outcomes are known.
 */
export function isSampledReject(evaluationId: string, samplePct: number): boolean {
  const b = createHash("sha256").update(evaluationId).digest()[0];
  return b % 100 < samplePct;
}

export class Ledger {
  private records: LedgerRecord[] = [];

  constructor(private path: string) {
    this.load();
  }

  load(): void {
    this.records = [];
    if (!existsSync(this.path)) return;
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        this.records.push(JSON.parse(t) as LedgerRecord);
      } catch {
        // A torn final line after a crash is skipped, never fatal.
      }
    }
  }

  private append(rec: LedgerRecord): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(rec) + "\n");
    this.records.push(rec);
  }

  appendEvaluation(rec: EvaluationRecord): void {
    this.append(rec);
  }

  appendRecheck(rec: RecheckRecord): void {
    this.append(rec);
  }

  evaluations(): EvaluationRecord[] {
    return this.records.filter((r): r is EvaluationRecord => r.kind === "evaluation");
  }

  rechecks(): RecheckRecord[] {
    return this.records.filter((r): r is RecheckRecord => r.kind === "recheck");
  }

  evaluationById(id: string): EvaluationRecord | undefined {
    return this.evaluations().find((r) => r.evaluation.id === id);
  }

  /** Re-checks due at `now` that have no RecheckRecord yet. */
  dueRechecks(now: Date): { evaluation: EvaluationRecord; horizon: "+1h" | "+24h" }[] {
    const done = new Set(this.rechecks().map((r) => `${r.evaluationId}|${r.horizon}`));
    const out: { evaluation: EvaluationRecord; horizon: "+1h" | "+24h" }[] = [];
    for (const ev of this.evaluations()) {
      for (const rc of ev.rechecks) {
        if (Date.parse(rc.dueAt) <= now.getTime() && !done.has(`${ev.evaluation.id}|${rc.horizon}`)) {
          out.push({ evaluation: ev, horizon: rc.horizon });
        }
      }
    }
    return out;
  }

  stats(): LedgerStats {
    const evals = this.evaluations();
    const alerts = evals.filter((e) => e.evaluation.decision === "alert");
    const rejects = evals.filter((e) => e.evaluation.decision === "reject");
    const recheckByKey = new Map(this.rechecks().map((r) => [`${r.evaluationId}|${r.horizon}`, r]));

    let hits = 0, misses = 0, flats = 0, gradedAlerts = 0;
    for (const a of alerts) {
      const g = recheckByKey.get(`${a.evaluation.id}|+24h`)?.grade ?? null;
      if (g) {
        gradedAlerts++;
        if (g === "HIT") hits++;
        else if (g === "MISS") misses++;
        else flats++;
      }
    }
    let sampledGraded = 0, rugsCaught = 0;
    for (const rj of rejects) {
      if (!rj.rejectSampled) continue;
      const g = recheckByKey.get(`${rj.evaluation.id}|+24h`)?.grade ?? null;
      if (g) {
        sampledGraded++;
        if (g === "RUG-CAUGHT") rugsCaught++;
      }
    }
    return {
      evaluations: evals.length,
      alerts: alerts.length,
      rejects: rejects.length,
      gradedAlerts,
      hits,
      misses,
      flats,
      hitRate: gradedAlerts >= 30 ? hits / gradedAlerts : null,
      sampledRejectsGraded: sampledGraded,
      rugsCaught,
      rugsCaughtRate: sampledGraded >= 30 ? rugsCaught / sampledGraded : null,
    };
  }
}
