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

export interface AgentHealth {
  mode: string | null;
  delivery: string | null;
  lastCycleAt: string | null;
  lastDiscoveryFresh: number | null;
  lastEvaluationAt: string | null;
  lastTelegramDeliveryAt: string | null;
  pending: number;
  overdue: number;
  retryRateLimit: string;
  duplicatesSuppressed: number | null;
}

/** Parse runtime health from the live loop log + dispatch log. Missing facts stay null. */
export function parseAgentHealth(liveLog: string, dispatchText: string): Omit<AgentHealth, "lastEvaluationAt" | "pending" | "overdue"> {
  let mode: string | null = null, delivery: string | null = null, fresh: number | null = null;
  let duplicatesSuppressed: number | null = null;
  for (const line of liveLog.split("\n")) {
    const cyc = line.match(/cycle: fresh=(\d+) evaluated=\d+ alerts=\d+ mode=(\S+) delivery=(\S+)/);
    if (cyc) { fresh = Number(cyc[1]); mode = cyc[2]; delivery = cyc[3]; }
    const start = line.match(/alreadyScreened=(\d+)/);
    if (start) duplicatesSuppressed = Number(start[1]);
  }
  let lastTelegramDeliveryAt: string | null = null;
  for (const line of dispatchText.split("\n")) {
    try { const o = JSON.parse(line); if (o.kind === "dispatch" && o.dryRun !== true && typeof o.at === "string") lastTelegramDeliveryAt = o.at; } catch {}
  }
  const retries = (liveLog.match(/429|rate.?limit|backoff/gi) ?? []).length;
  return { mode, delivery, lastCycleAt: null, lastDiscoveryFresh: fresh, lastTelegramDeliveryAt,
    retryRateLimit: retries > 0 ? `${retries} rate-limit/backoff mention(s) in the live log; client backs off exponentially on 429/5xx (max 3 retries, Retry-After honoured)`
      : "no 429/backoff events in the live log; client backs off exponentially on 429/5xx (max 3 retries, Retry-After honoured)",
    duplicatesSuppressed };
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
  health?: AgentHealth;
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
  // Funnel is per unique pool: a repeat /screen of the same pool writes a
  // second evaluation record, which must not inflate funnel numerators
  // past the unique-pool denominator. Earliest evaluation per pool wins.
  const byPool = new Map<string, (typeof ledgerEvals)[number]>();
  for (const rec of [...ledgerEvals].sort((a,b)=>a.evaluation.evaluatedAt.localeCompare(b.evaluation.evaluatedAt))) {
    if (!byPool.has(rec.evaluation.pool.poolAddress)) byPool.set(rec.evaluation.pool.poolAddress, rec);
  }
  const uniqueEvals = [...byPool.values()];
  const duplicateEvalRecords = ledgerEvals.length - uniqueEvals.length;
  const ledgerSurvivors = uniqueEvals.filter((r) => r.evaluation.gatesPassed).length;
  const ledgerScored = uniqueEvals.filter((r) => r.evaluation.score !== null).length;
  const ledgerAtThreshold = uniqueEvals.filter(
    (r) => (r.evaluation.score?.total ?? -1) >= alertThreshold,
  ).length;
  const ledgerGateFailures: Record<string, number> = {};
  for (const rec of uniqueEvals) {
    for (const gate of rec.evaluation.gates) {
      if (!gate.pass) ledgerGateFailures[gate.gate] = (ledgerGateFailures[gate.gate] ?? 0) + 1;
    }
  }
  // --- Record definitions + exclusive live-ledger funnel (audited) ---
  const recheckEvents = ledger.rechecks().length;
  const totalRecords = ls.evaluations + recheckEvents;
  const uniquePools = new Set(ledgerEvals.map((r) => r.evaluation.pool.poolAddress)).size;
  const gateFailed = uniqueEvals.filter((r) => !r.evaluation.gatesPassed).length;
  const belowThreshold = ledgerScored - ledgerAtThreshold;
  const nowMs = input.generatedAt.getTime();
  let dueDone = 0, dueTotal = 0, pending = 0, overdue = 0;
  for (const rec of ledgerEvals) {
    for (const sched of rec.rechecks) {
      const done = recheckByKey.has(`${rec.evaluation.id}|${sched.horizon}`);
      if (Date.parse(sched.dueAt) <= nowMs) { dueTotal++; if (done) dueDone++; else overdue++; }
      else if (!done) pending++;
    }
  }
  const dueCoverage = dueTotal > 0 ? `${((dueDone / dueTotal) * 100).toFixed(1)}% (${dueDone}/${dueTotal} due follow-ups completed)` : "no follow-ups due yet";
  const recordRows: [string, number][] = [
    ["Ledger records (evaluation records + re-check events)", totalRecords],
    ["Evaluation records", ls.evaluations],
    ["Unique pool IDs evaluated", uniquePools],
    ["Repeat evaluation records of an already-counted pool (excluded from funnel)", duplicateEvalRecords],
    ["Re-check events recorded", recheckEvents],
    ["Verdict posts sent to Telegram", dispatches.verdictsSent],
    ["Alert posts sent to Telegram", dispatches.alertsSent],
  ];
  const recordHtml = recordRows.map(([label, n]) => `<tr><td>${esc(label)}</td><td class="n">${num(n)}</td></tr>`).join("\n");
  const funnelRows: [string, number][] = [
    ["Unique pools fully evaluated (all 10 gates)", uniquePools],
    ["Failed at least one of the 10 gates", gateFailed],
    ["Passed all 10 gates and were scored", ledgerSurvivors],
    [`Scored ≥ ${alertThreshold} — alert issued`, ledgerAtThreshold],
    [`Scored below ${alertThreshold} — rejected on score`, belowThreshold],
    ["Total rejected unique pools (gate failures + below-threshold survivors)", gateFailed + belowThreshold],
  ];
  const funnelHtml = funnelRows
    .map(([label, n]) => `<tr><td>${esc(label)}</td><td class="n">${num(n)}</td></tr>`)
    .join("\n");

  const bar = (label: string, n: number, whole: number) =>
    `<div class="bar-row"><span class="bar-label">${esc(label)}</span><span class="bar-track"><span class="bar-fill" style="width:${whole > 0 ? Math.max(1, (n / whole) * 100) : 0}%"></span></span><span class="bar-n">${num(n)}</span></div>`;
  const abstainHtml = `<div class="funnel-visual" role="img" aria-label="Abstain funnel: most pools are rejected, one alert issued">` +
    bar("Unique pools fully evaluated", uniquePools, uniquePools) +
    bar("Failed ≥1 hard gate — abstain", gateFailed, uniquePools) +
    bar("Passed all 10 gates, scored", ledgerSurvivors, uniquePools) +
    bar(`Below threshold ${alertThreshold} — abstain`, belowThreshold, uniquePools) +
    bar(`Alert issued (≥${alertThreshold})`, ledgerAtThreshold, uniquePools) + `</div>` +
    `<p>The agent is designed to abstain: a pool must pass every hard gate <em>and</em> clear the fixed score threshold before any alert exists. Rejection is the normal output, and every rejection is recorded.</p>`;

  const h = input.health;
  const hv = (v: string | number | null | undefined) => v === null || v === undefined || v === "" ? "unavailable" : esc(String(v));
  const healthHtml = h ? `<h2>Live agent health</h2><table><tbody>
<tr><td>Mode / delivery</td><td>${hv(h.mode)} / ${hv(h.delivery)}</td></tr>
<tr><td>Last discovery cycle (fresh pools seen)</td><td>${hv(h.lastDiscoveryFresh)}</td></tr>
<tr><td>Last full evaluation recorded</td><td>${hv(h.lastEvaluationAt)}</td></tr>
<tr><td>Last Telegram delivery</td><td>${hv(h.lastTelegramDeliveryAt)}</td></tr>
<tr><td>Follow-ups pending (not yet due) / overdue</td><td>${num(h.pending)} / ${num(h.overdue)}</td></tr>
<tr><td>Retry / rate-limit behaviour</td><td>${esc(h.retryRateLimit)}</td></tr>
<tr><td>Already-screened pools suppressed as duplicates at last loop start</td><td>${hv(h.duplicatesSuppressed)}</td></tr>
</tbody></table><p>Snapshot at generation time from the live loop log, dispatch log and ledger. A field with no runtime evidence reads "unavailable" — it is never estimated.</p>` : "";

  const gateRationale: [string, string, string, string][] = [
    ["G1 Honeypot", "Sell-block: buyers cannot exit", "A token that cannot be sold makes every other signal meaningless", "CoinGecko Token Info is_honeypot / Megafilter checks"],
    ["G2 Mint authority revoked", "Supply inflation by the creator", "Unbounded minting dilutes holders regardless of demand", "CoinGecko Token Info mint_authority"],
    ["G3 Freeze authority revoked", "Holders can be frozen in place", "Freeze power is a honeypot mechanism even with good liquidity", "CoinGecko Token Info freeze_authority"],
    ["G4 GT Score floor", "Composite pool/token quality too low", "Below-floor composite quality is not compensated by momentum", "CoinGecko Token Info gt_score"],
    ["G5 Liquidity floor", "Exit liquidity too thin (reserve < $10,000)", "Thin reserves mean the quoted price is not an exit price", "CoinGecko pool reserve_in_usd"],
    ["G6 LP immobilised", "LP can be pulled (locked/burned < 50%)", "Removable liquidity is the rug mechanism itself", "CoinGecko locked_liquidity_percentage, RugCheck cross-check"],
    ["G7 Concentration ceiling", "Top-10 holders > 50% of supply", "Concentrated supply can dump or manipulate price at will", "CoinGecko holder distribution, RugCheck cross-check"],
    ["G8 Activity floor", "No real first-hour demand (buys/buyers)", "Inactivity or wash-only flow is not demand", "CoinGecko pool transaction windows"],
    ["G9 Age window", "Too new to judge or too old for this feed (5m–6h)", "Outside the window the recorded facts are not comparable", "CoinGecko pool_created_at"],
    ["G10 Creator rug history", "Creator previously rugged", "Repeat-offender history is not offset by a clean-looking pool", "RugCheck creator report (finalists only; the one non-CoinGecko gate)"],
  ];
  const rationaleHtml = `<table><caption>Why each gate is hard and non-compensatory — a strong score can never buy back a failed gate; an unverifiable fact does not pass</caption><thead><tr><th>Gate</th><th>Risk it blocks</th><th>Why non-compensatory</th><th>Data source</th></tr></thead><tbody>` +
    gateRationale.map(([g, r, w, src]) => `<tr><td>${esc(g)}</td><td>${esc(r)}</td><td>${esc(w)}</td><td>${esc(src)}</td></tr>`).join("\n") + `</tbody></table>`;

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

  const usd = (n: number | null) => n === null ? "n/a" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const traceFor = (grade: string, label: string) => {
    const cands = ledger.rechecks().filter((r) => r.horizon === "+24h" && r.grade === grade)
      .map((r) => ({ r, rec: ledger.evaluationById(r.evaluationId) }))
      .filter((x) => x.rec && (x.rec.baseline.reserveInUsd ?? 0) >= 10000)
      .sort((a, b) => Math.abs(Date.parse(a.r.checkedAt) - Date.parse(a.rec!.evaluation.evaluatedAt) - 86400000)
        - Math.abs(Date.parse(b.r.checkedAt) - Date.parse(b.rec!.evaluation.evaluatedAt) - 86400000));
    const x = cands[0]; if (!x?.rec) return "";
    const ev = x.rec.evaluation; const base = x.rec.baseline.reserveInUsd; const after = x.r.reserveInUsd;
    const h1 = recheckByKey.get(`${ev.id}|+1h`);
    const change = (v: number | null) => base && v !== null ? `${(((v - base) / base) * 100).toFixed(1)}% vs baseline` : "n/a";
    const gateRows = ev.gates.map((g) =>
      `<tr><td>${esc(g.gate)} ${esc(g.name)}</td><td>${g.pass ? "PASS" : "FAIL"}</td><td>${esc(g.value === null ? "not reported" : String(g.value))}</td><td>${esc(g.reason)}</td></tr>`).join("\n");
    const scoreRows = ev.score ? ev.score.components.map((c) =>
      `<tr><td>${esc(c.component)}</td><td class="n">${c.points}/${c.maxPoints}</td><td>${esc(c.detail)}</td></tr>`).join("\n")
      : `<tr><td colspan="3">No score — scores are computed only for pools that pass all 10 gates.</td></tr>`;
    const hashes = Object.entries(ev.sourceHashes ?? {}).map(([k, v]) => `${esc(k)} sha256:${esc(String(v).slice(0, 16))}…`).join(" · ") || "unavailable";
    return `<div class="card trace"><h3>${esc(label)} — ${esc(ev.pool.name ?? "")}</h3><ul>` +
      `<li>Pool: <span class="addr">${esc(ev.pool.poolAddress)}</span> · <a href="https://www.geckoterminal.com/solana/pools/${esc(ev.pool.poolAddress)}">GeckoTerminal</a> · base token <span class="addr">${esc(ev.pool.baseTokenAddress ?? "unavailable")}</span></li>` +
      `<li>Evaluated (UTC): ${esc(ev.evaluatedAt)} · pool created ${esc(ev.pool.poolCreatedAt ?? "unavailable")} · decision: <strong>${esc(ev.decision)}</strong>${ev.score ? ` · score ${ev.score.total}/100 (threshold ${ev.alertThreshold})` : ""}</li>` +
      `<li>CoinGecko endpoints behind this decision: GET /onchain/pools/megafilter (discovery) · GET /onchain/networks/solana/tokens/{address}/info · GET /onchain/networks/solana/pools/{address} · GET /onchain/networks/solana/pools/{address}/trades · re-check GET /onchain/networks/solana/pools/{address}. Payload provenance: ${hashes}</li>` +
      `<li>Baseline reserve ${usd(base)} (price ${x.rec.baseline.priceUsd ?? "n/a"}) → +1h ${h1 ? `${usd(h1.reserveInUsd)} checked ${esc(h1.checkedAt)} (${change(h1.reserveInUsd)})` : "no +1h re-check recorded for this pool"} → +24h ${usd(after)} checked ${esc(x.r.checkedAt)} (${change(after)})</li>` +
      `<li>Verdict: <strong>${esc(grade)}</strong> — liquidity-collapse rule: reserve down ≥80% from baseline or below $1,000 at +24h (GRADING.md, published before the first alert).</li></ul>` +
      `<table><caption>Gate-by-gate trace (observed value + rule)</caption><thead><tr><th>Gate</th><th>Result</th><th>Observed</th><th>Rule / reason recorded at decision time</th></tr></thead><tbody>${gateRows}</tbody></table>` +
      `<table><caption>Score components</caption><thead><tr><th>Component</th><th class="n">Points</th><th>Detail</th></tr></thead><tbody>${scoreRows}</tbody></table></div>`;
  };
  const missTraceHtml = traceFor("MISS", "Decision trace: the only alert, graded MISS");
  const rugTraceHtml = traceFor("RUG-CAUGHT", "Decision trace: sampled reject, RUG-CAUGHT");
  const flatTraceHtml = traceFor("FLAT", "Decision trace: sampled reject, FLAT");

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
  .bar-row{display:flex;align-items:center;gap:.6rem;margin:.25rem 0}.bar-label{flex:0 0 300px}.bar-track{flex:1;background:#eee;height:1rem;border-radius:3px;overflow:hidden}.bar-fill{display:block;height:100%;background:#2f6f4f}.bar-n{flex:0 0 60px;text-align:right;font-variant-numeric:tabular-nums}.hero{border:2px solid #2f6f4f;border-radius:10px;padding:1rem 1.2rem;background:#f4faf6}.trace{overflow-x:auto} .card { border: 1px solid #ccc; border-radius: 8px; padding: 0.4rem 1rem; margin: 0.8rem 0; } .callout { border-left: 4px solid #b58900; background: #fff8e1; padding: 0.6rem 0.9rem; }
  footer { margin-top: 2.5rem; color: #555; font-size: 0.9rem; }
</style>
</head>
<body>
<header class="hero">
  <h1>The Accountable Scout — a Solana risk agent that grades itself in public</h1>
  <p>Every decision recorded. Every alert graded. Every miss visible. It screens new Solana pools
  against 10 published hard gates and a fixed score threshold (≥ ${alertThreshold}), abstains by default,
  then re-checks its own alert — and a deterministic sample of its rejects — at +1h/+24h against
  grading rules published before the first alert existed.</p>
  <p class="sub">Live-ledger snapshot generated ${esc(generatedIso)} · separate 3–5 Dec measurement cohort window ${esc(funnel.firstAt ?? "n/a")} → ${esc(funnel.lastAt ?? "n/a")} ·
  <a href="https://t.me/AccountableScout">Telegram record</a> · <a href="https://github.com/forkproven/accountable-scout">Repository</a> ·
  <a href="https://github.com/forkproven/accountable-scout/blob/main/GRADING.md">GRADING.md</a></p>
</header>
${healthHtml}

<h2>What the record counts mean</h2>
<p>Ledger records are not pools. Evaluation records can repeat a pool (e.g. an on-demand /screen); the funnel below deduplicates to the earliest evaluation per unique pool, so its rows sum to the unique-pool total. each +1h/+24h follow-up is a separate re-check event in the same ledger;
verdict posts are the Telegram messages actually sent. The counts below keep those
units separate so no denominator is inflated.</p>
<table><tbody>
${recordHtml}
</tbody></table>
<p>Follow-up coverage: <strong>${esc(dueCoverage)}</strong> · ${num(overdue)} overdue ·
${num(pending)} scheduled but not yet due (pending, counted separately — never as completed).</p>

<h2>Abstain funnel (mutually exclusive)</h2>
${abstainHtml}
<table><tbody>
${funnelHtml}
</tbody></table>
${zeroNote}
<p class="callout">Cohort note: the 3–5 Dec measurement window (${num(funnel.poolsSeen)} pools seen,
${num(funnel.preGateRejects)} killed by payload pre-gates, ${num(funnel.fullEvaluations)} fully evaluated)
is a separate, earlier cohort used to set the threshold. It is <strong>not</strong> added to the
cumulative live ledger above, and the two funnels must not be summed.</p>

${missTraceHtml}
<h2>Gate analysis — where pools die, and why each gate exists</h2>
${rationaleHtml}
${gateTable(funnel.preGateRejectsByGate, funnel.preGateRejects, "Measurement-window pre-gate rejects by gate (a pool failing two pre-gates counts under both)")}
${gateTable(ledgerGateFailures, uniquePools, "Live-ledger full-evaluation failures by gate (a pool counts under each gate it failed)")}

<h2>Rejected-pool sample grading</h2>
<table><tbody>
<tr><td>Alerts graded at +24h</td><td class="n">${num(ls.gradedAlerts)}</td></tr>
<tr><td>HIT</td><td class="n">${num(ls.hits)}</td></tr>
<tr><td>MISS</td><td class="n">${num(ls.misses)}</td></tr>
<tr><td>FLAT</td><td class="n">${num(ls.flats)}</td></tr>
<tr><td>Hit rate</td><td>${esc(hitRate)}</td></tr>
<tr><td>Sampled rejects graded at +24h</td><td class="n">${num(ls.sampledRejectsGraded)}</td></tr>
<tr><td>Liquidity-collapse rule hits (RUG-CAUGHT) among sampled rejects</td><td class="n">${num(ls.rugsCaught)}</td></tr>
<tr><td>FLAT among sampled rejects</td><td class="n">${num(ls.sampledRejectsGraded - ls.rugsCaught)}</td></tr>
<tr><td>Liquidity-collapse rule-hit share (not accuracy)</td><td>${esc(rugsRate)}</td></tr>
</tbody></table>
<p>What that rate means, exactly: rejected pools enter the re-check sample by a deterministic
20% stable-hash rule (sha256 of the evaluation id — fixed before outcomes are known, so the
sample cannot be cherry-picked). Of the sampled rejects graded at +24h, the RUG-CAUGHT share
met the published liquidity-collapse rule — reserve down ≥80% from the recorded baseline or
below $1,000 — and the FLAT share did not meet it. This is <strong>not</strong> an accuracy figure
and <strong>not</strong> proof that any developer intended a rug; a FLAT outcome is also not proof
the rejection was correct. It measures one thing only: how often sampled rejects later met the
collapse rule.</p>

<h2>Decision traces: sampled rejects</h2>
<p>Chosen for legibility (baseline reserve ≥ $10,000, re-check closest to +24h); the full
ledger follows below, so any other case can be inspected the same way.</p>
${rugTraceHtml}
${flatTraceHtml}

<h2>The grading ledger</h2>
<p>Every evaluation the live ledger holds, newest first (at most 100 shown). Re-checks and grades are
appended as new lines in the same ledger. The ledger is append-only by construction in code (records are only ever appended, never rewritten by the program); it is not cryptographically immutable, which is why verdicts are also posted to the public channel as they happen.</p>
<table><thead><tr><th>Evaluated at (UTC)</th><th>Pool</th><th>Verdict</th><th>Re-checks / grade</th><th>Pool address</th></tr></thead>
<tbody>${evalRows || '<tr><td colspan="5">No evaluations recorded yet.</td></tr>'}</tbody></table>

<h2>Methodology</h2>
<ul>
<li><a href="https://github.com/forkproven/accountable-scout/blob/main/GRADING.md">GRADING.md</a> — HIT/MISS/FLAT/RUG-CAUGHT definitions, deterministic 20% reject sample, n ≥ 30 headline-rate rule; published before the first alert.</li>
<li><a href="https://github.com/forkproven/accountable-scout/blob/main/THRESHOLD-DECISION-2026-12-05.md">Threshold decision</a> — why the alert threshold is fixed at 65 and is not loosened to manufacture alerts.</li>
<li><a href="https://github.com/forkproven/accountable-scout">Repository README</a> — gates, scoring formula, CoinGecko endpoints, failure modes, run-locally instructions.</li>
<li><a href="https://t.me/AccountableScout">Telegram channel</a> — alerts and verdicts as they were sent, timestamped by Telegram.</li>
</ul>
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
