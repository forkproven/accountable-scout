/**
 * Public stats page — the Scout's track record, rendered from its own
 * data files: the survivor-measurement log (the screening funnel) and
 * the append-only alert ledger (evaluations, re-checks, grades), plus
 * the live loop's dispatch log (what was actually SENT to Telegram).
 *
 * Honesty rules, same as everywhere else in this project:
 *  - Zeros are printed as zeros. If no pool has survived the gates, the
 *    page says so and shows the funnel that produced the zero — it does
 *    not invent traction, round a zero up, or hide the reject counts.
 *  - Headline rates follow GRADING.md: withheld until n >= 30 graded.
 *  - Every number on the page is recomputed from the source lines at
 *    generation time; nothing is cached or hand-entered.
 */
import type { LedgerStats } from "./types.js";
import type { Ledger } from "./ledger.js";

export interface FunnelStats {
  /** Distinct pools seen by the measurement runner (screened + evaluated). */
  poolsSeen: number;
  /** Pools killed by the zero-cost payload pre-gates (G9/G5/G8). */
  preGateRejects: number;
  /**
   * Pre-gate kills per gate. A pool failing two pre-gates counts under
   * both — the runner records every failed gate, so these sum to more
   * than preGateRejects. The page labels them as such.
   */
  preGateRejectsByGate: Record<string, number>;
  /** Pools that passed the pre-gates and received a full G1–G10 evaluation. */
  fullEvaluations: number;
  /** Full-evaluation gate failures per gate (a pool counts under each gate it failed). */
  fullEvalFailuresByGate: Record<string, number>;
  /** Full evaluations that passed all 10 gates. */
  survivors: number;
  /** Survivors that received a score (scores exist only for survivors). */
  scoresRecorded: number;
  wouldAlertAt65: number;
  wouldAlertAt75: number;
  /** Evaluation errors recorded by the runner (API failures etc.). */
  errors: number;
  firstAt: string | null;
  lastAt: string | null;
}

interface MeasurementLine {
  kind?: string;
  at?: string;
  poolAddress?: string;
  outcome?: string;
  failedGates?: unknown;
  gatesPassed?: boolean;
  gates?: { gate?: string; pass?: boolean }[];
  score?: number | null;
  wouldAlertAt65?: boolean;
  wouldAlertAt75?: boolean;
}

function parseLines(text: string): MeasurementLine[] {
  const out: MeasurementLine[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as MeasurementLine);
    } catch {
      // Torn line after a crash — skipped, never fatal (same rule as the ledger).
    }
  }
  return out;
}

/** Aggregate the survivor-measurement JSONL into funnel numbers. */
export function parseMeasurement(text: string): FunnelStats {
  const seen = new Set<string>();
  const preRejected = new Set<string>();
  const evaluated = new Set<string>();
  const preByGate: Record<string, number> = {};
  const evalFailByGate: Record<string, number> = {};
  let survivors = 0;
  let scoresRecorded = 0;
  let wouldAlertAt65 = 0;
  let wouldAlertAt75 = 0;
  let errors = 0;
  let firstAt: string | null = null;
  let lastAt: string | null = null;

  for (const o of parseLines(text)) {
    if (typeof o.at === "string") {
      if (firstAt === null || o.at < firstAt) firstAt = o.at;
      if (lastAt === null || o.at > lastAt) lastAt = o.at;
    }
    if (o.kind === "error") {
      errors++;
      continue;
    }
    if (typeof o.poolAddress !== "string") continue;
    if (o.kind === "screened") {
      seen.add(o.poolAddress);
      // Per-pool tallies: a repeated line for the same pool (restart
      // artefact) must not inflate the gate counts past the pool count.
      if (preRejected.has(o.poolAddress)) continue;
      preRejected.add(o.poolAddress);
      const failed = Array.isArray(o.failedGates) ? o.failedGates : [];
      for (const g of failed) {
        if (typeof g === "string") preByGate[g] = (preByGate[g] ?? 0) + 1;
      }
    } else if (o.kind === "evaluation") {
      seen.add(o.poolAddress);
      if (evaluated.has(o.poolAddress)) continue;
      evaluated.add(o.poolAddress);
      if (o.gatesPassed === true) survivors++;
      if (typeof o.score === "number") scoresRecorded++;
      if (o.wouldAlertAt65 === true || (typeof o.score === "number" && o.score >= 65)) wouldAlertAt65++;
      if (o.wouldAlertAt75 === true || (typeof o.score === "number" && o.score >= 75)) wouldAlertAt75++;
      for (const g of o.gates ?? []) {
        if (typeof g.gate === "string" && g.pass === false) {
          evalFailByGate[g.gate] = (evalFailByGate[g.gate] ?? 0) + 1;
        }
      }
    }
  }
  return {
    poolsSeen: seen.size,
    preGateRejects: preRejected.size,
    preGateRejectsByGate: preByGate,
    fullEvaluations: evaluated.size,
    fullEvalFailuresByGate: evalFailByGate,
    survivors,
    scoresRecorded,
    wouldAlertAt65,
    wouldAlertAt75,
    errors,
    firstAt,
    lastAt,
  };
}

export interface DispatchStats {
  /** Alert posts actually sent to Telegram (dry-run dispatches excluded). */
  alertsSent: number;
  /** Verdict posts actually sent to Telegram (dry-run dispatches excluded). */
  verdictsSent: number;
  /** Dispatches recorded in dry-run mode (formatted, never sent). */
  dryRunDispatches: number;
}

/** Count real sends in the live loop's dispatch log (data/dispatch.jsonl). */
export function countDispatches(text: string): DispatchStats {
  const out: DispatchStats = { alertsSent: 0, verdictsSent: 0, dryRunDispatches: 0 };
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let o: { kind?: string; surface?: string; dryRun?: boolean };
    try {
      o = JSON.parse(t);
    } catch {
      continue;
    }
    if (o.kind !== "dispatch") continue;
    if (o.dryRun === true) {
      out.dryRunDispatches++;
    } else if (o.surface === "alert") {
      out.alertsSent++;
    } else if (o.surface === "verdict") {
      out.verdictsSent++;
    }
  }
  return out;
}

// --- HTML rendering ---

export function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const num = (n: number) => n.toLocaleString("en-US");
const pctOf = (part: number, whole: number) =>
  whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";

const gateOrder = (a: string, b: string) =>
  Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, ""));

function gateTable(byGate: Record<string, number>, denominator: number, caption: string): string {
  const rows = Object.entries(byGate)
    .sort(([a], [b]) => gateOrder(a, b))
    .map(
      ([gate, n]) =>
        `<tr><td>${esc(gate)}</td><td class="n">${num(n)}</td><td class="n">${pctOf(n, denominator)}</td></tr>`,
    )
    .join("\n");
  return `<table><caption>${esc(caption)}</caption><thead><tr><th>Gate</th><th class="n">Pools</th><th class="n">Share</th></tr></thead><tbody>${rows || '<tr><td colspan="3">none recorded</td></tr>'}</tbody></table>`;
}

export interface StatsPageInput {
  funnel: FunnelStats;
  ledgerStats: LedgerStats;
  ledger: Ledger;
  dispatches: DispatchStats;
  alertThreshold: number;
  generatedAt: Date;
}

/**
 * Render the self-contained stats page (inline CSS, no scripts, no
 * external resources — the file works offline and from a file:// URL).
 */
export function renderStatsPage(input: StatsPageInput): string {
  const { funnel, ledgerStats: ls, ledger, dispatches, alertThreshold } = input;
  const generatedIso = input.generatedAt.toISOString();
  const recheckByKey = new Map(
    ledger.rechecks().map((r) => [`${r.evaluationId}|${r.horizon}`, r]),
  );

  const ledgerEvals = ledger.evaluations();
  const ledgerSurvivors = ledgerEvals.filter((r) => r.evaluation.gatesPassed).length;
  const ledgerScored = ledgerEvals.filter((r) => r.evaluation.score !== null).length;
  const ledgerAtThreshold = ledgerEvals.filter(
    (r) => (r.evaluation.score?.total ?? -1) >= alertThreshold,
  ).length;
  const ledgerGateFailures: Record<string, number> = {};
  for (const rec of ledgerEvals) {
    for (const gate of rec.evaluation.gates) {
      if (!gate.pass) ledgerGateFailures[gate.gate] = (ledgerGateFailures[gate.gate] ?? 0) + 1;
    }
  }
  const funnelRows: [string, number][] = [
    ["Pools screened (measurement window)", funnel.poolsSeen],
    ["Rejected by the payload pre-gates (G9 age · G5 liquidity · G8 activity)", funnel.preGateRejects],
    ["Fully evaluated in the measurement window", funnel.fullEvaluations],
    ["Fully evaluated in the live ledger (all 10 gates)", ls.evaluations],
    ["Rejected in the live ledger", ls.rejects],
    ["Passed all 10 gates in the live ledger (survivors)", ledgerSurvivors],
    ["Survivors scored in the live ledger", ledgerScored],
    [`Survivors scoring ≥ ${alertThreshold} (the alert threshold)`, ledgerAtThreshold],
    ["Alerts recorded in the ledger", ls.alerts],
    ["Alerts actually sent to Telegram", dispatches.alertsSent],
    ["Verdict posts sent to Telegram", dispatches.verdictsSent],
  ];
  const funnelHtml = funnelRows
    .map(([label, n]) => `<tr><td>${esc(label)}</td><td class="n">${num(n)}</td></tr>`)
    .join("\n");

  const zeroNote =
    ls.alerts === 0
      ? `<p class="callout">No alerts yet — and this page will not pretend otherwise. ` +
        `Every pool measured so far was rejected by the published gates before it could be scored, ` +
        `so the Scout has sent ${dispatches.alertsSent} alerts and has ${ls.gradedAlerts} graded outcomes. ` +
        `The funnel above is the whole story: the filter is the product, and its rejects are published, not hidden.</p>`
      : "";

  const hitRate =
    ls.hitRate === null
      ? `withheld until 30 alerts are graded (GRADING.md) — ${ls.gradedAlerts} graded so far`
      : `${(ls.hitRate * 100).toFixed(1)}% over ${ls.gradedAlerts} graded alerts`;
  const rugsRate =
    ls.rugsCaughtRate === null
      ? `withheld until 30 sampled rejects are graded (GRADING.md) — ${ls.sampledRejectsGraded} graded so far`
      : `${(ls.rugsCaughtRate * 100).toFixed(1)}% over ${ls.sampledRejectsGraded} graded sampled rejects`;

  const evalRows = [...ledger.evaluations()]
    .sort((a, b) => (a.evaluation.evaluatedAt < b.evaluation.evaluatedAt ? 1 : -1))
    .slice(0, 100)
    .map((rec) => {
      const ev = rec.evaluation;
      const cells: string[] = [];
      for (const sched of rec.rechecks) {
        const done = recheckByKey.get(`${ev.id}|${sched.horizon}`);
        if (done) {
          cells.push(
            sched.horizon === "+24h"
              ? `${sched.horizon}: ${esc(done.grade ?? "UNGRADED")}`
              : `${sched.horizon}: checked`,
          );
        } else {
          const overdue = Date.parse(sched.dueAt) <= input.generatedAt.getTime();
          cells.push(`${sched.horizon}: ${overdue ? "overdue" : "pending"} (due ${esc(sched.dueAt)})`);
        }
      }
      const grading = cells.length > 0 ? cells.join("<br>") : "no re-checks scheduled";
      const failed = ev.gates.filter((g) => !g.pass).map((g) => g.gate).join(", ");
      const verdict =
        ev.decision === "alert"
          ? `ALERT · score ${ev.score?.total ?? "?"}/100`
          : `REJECTED · failed ${esc(failed || "score below threshold")}${rec.rejectSampled ? " · sampled for rug re-check" : ""}`;
      return (
        `<tr><td>${esc(ev.evaluatedAt)}</td><td>${esc(ev.pool.name ?? ev.pool.poolAddress)}</td>` +
        `<td>${verdict}</td><td>${grading}</td><td class="addr">${esc(ev.pool.poolAddress)}</td></tr>`
      );
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Accountable Scout — public track record</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 2rem auto; max-width: 880px; padding: 0 1rem; color: #1a1a1a; line-height: 1.45; }
  h1 { font-size: 1.6rem; margin-bottom: 0.2rem; }
  h2 { font-size: 1.15rem; margin-top: 2rem; }
  .sub { color: #555; margin-top: 0; }
  table { border-collapse: collapse; width: 100%; margin: 0.8rem 0; }
  caption { text-align: left; font-weight: 600; padding: 0.3rem 0; }
  th, td { border: 1px solid #ccc; padding: 0.35rem 0.6rem; text-align: left; vertical-align: top; }
  th.n, td.n { text-align: right; }
  td.addr { font-family: ui-monospace, monospace; font-size: 0.8rem; word-break: break-all; }
  .callout { border-left: 4px solid #b58900; background: #fff8e1; padding: 0.6rem 0.9rem; }
  footer { margin-top: 2.5rem; color: #555; font-size: 0.9rem; }
</style>
</head>
<body>
<header>
  <h1>🛰 The Accountable Scout — public track record</h1>
  <p class="sub">Solana new-pool screening with published gates and a published scoring formula.
  Every alert is re-checked at +1h and graded at +24h, in public. Generated ${esc(generatedIso)}.
  Measurement window: ${esc(funnel.firstAt ?? "n/a")} → ${esc(funnel.lastAt ?? "n/a")}. Alert threshold: score ≥ ${alertThreshold}.</p>
</header>

<h2>The funnel</h2>
<table><tbody>
${funnelHtml}
</tbody></table>
${zeroNote}

<h2>Where pools die</h2>
${gateTable(funnel.preGateRejectsByGate, funnel.preGateRejects, "Measurement-window pre-gate rejects by gate (a pool failing two pre-gates counts under both)")}
${gateTable(ledgerGateFailures, ls.evaluations, "Live-ledger full-evaluation failures by gate (a pool counts under each gate it failed)")}

<h2>Grading so far</h2>
<table><tbody>
<tr><td>Alerts graded at +24h</td><td class="n">${num(ls.gradedAlerts)}</td></tr>
<tr><td>HIT</td><td class="n">${num(ls.hits)}</td></tr>
<tr><td>MISS</td><td class="n">${num(ls.misses)}</td></tr>
<tr><td>FLAT</td><td class="n">${num(ls.flats)}</td></tr>
<tr><td>Hit rate</td><td>${esc(hitRate)}</td></tr>
<tr><td>Sampled rejects graded at +24h</td><td class="n">${num(ls.sampledRejectsGraded)}</td></tr>
<tr><td>RUG-CAUGHT among sampled rejects</td><td class="n">${num(ls.rugsCaught)}</td></tr>
<tr><td>FLAT among sampled rejects</td><td class="n">${num(ls.sampledRejectsGraded - ls.rugsCaught)}</td></tr>
<tr><td>Rugs-caught rate</td><td>${esc(rugsRate)}</td></tr>
</tbody></table>

<h2>The grading ledger</h2>
<p>Every evaluation the live ledger holds, newest first (at most 100 shown). Re-checks and grades are
append-only lines in the same ledger — history is never edited.</p>
<table><thead><tr><th>Evaluated at (UTC)</th><th>Pool</th><th>Verdict</th><th>Re-checks / grade</th><th>Pool address</th></tr></thead>
<tbody>${evalRows || '<tr><td colspan="5">No evaluations recorded yet.</td></tr>'}</tbody></table>

<footer>
  <p>Grading definitions (HIT / MISS / FLAT / RUG-CAUGHT, the n ≥ 30 rule for headline rates) were published in
  GRADING.md before the first alert. This page is regenerated from the raw measurement log, the alert ledger and
  the dispatch log by <code>npm run stats</code> — no number on it is typed by hand.</p>
  <p>Data by CoinGecko API. Not financial advice.</p>
</footer>
</body>
</html>
`;
}
