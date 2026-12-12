/**
 * Console formatter — Phase 1 alert output (the Telegram formatter in
 * Phase 2 renders the same anatomy). Field order follows ILMU.md §7:
 * verdict line, the deciding numbers, the warnings that remain, addresses,
 * traceability footer with CoinGecko attribution.
 */
import type { Evaluation, EvaluationRecord, RecheckRecord } from "./types.js";

const usd = (n: number | null) => (n === null ? "n/a" : `$${Math.round(n).toLocaleString("en-US")}`);

export function formatEvaluation(ev: Evaluation): string {
  const p = ev.pool;
  const lines: string[] = [];
  const title = p.name ?? p.poolAddress;
  if (ev.decision === "alert") {
    lines.push(`ALERT — ${title} — score ${ev.score?.total ?? "?"}/100`);
  } else {
    const failed = ev.gates.filter((g) => !g.pass).map((g) => g.gate).join(", ");
    lines.push(`REJECTED — ${title} — failed gate(s): ${failed || "score below threshold"}`);
  }
  lines.push(
    `Liquidity ${usd(p.reserveInUsd)} · FDV ${usd(p.fdvUsd)} · price $${p.priceUsd ?? "n/a"} · created ${p.poolCreatedAt ?? "n/a"}`,
  );
  for (const g of ev.gates) {
    lines.push(`  ${g.pass ? "PASS" : "FAIL"} ${g.gate} ${g.name}: ${g.reason}`);
  }
  if (ev.score) {
    for (const c of ev.score.components) {
      lines.push(`  score ${c.component}: ${c.points}/${c.maxPoints} — ${c.detail}`);
    }
    for (const w of ev.score.warnings) {
      lines.push(`  WARNING: ${w}`);
    }
  }
  lines.push(`Pool: ${p.poolAddress}`);
  if (p.baseTokenAddress) lines.push(`Token: ${p.baseTokenAddress}`);
  lines.push(`Evaluated at ${ev.evaluatedAt}. Verdict re-derivable from the published gates + formula (GRADING.md).`);
  if (ev.decision === "alert") {
    lines.push("Follow-up: this alert will be re-checked at +1h and graded at +24h, in public.");
  }
  lines.push("Data by CoinGecko API");
  return lines.join("\n");
}

// --- Phase 2: Telegram rendering (same anatomy, channel surface) ---

const pctChange = (from: number | null, to: number | null): string => {
  if (from === null || to === null || from <= 0) return "n/a";
  const pct = ((to - from) / from) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
};

/**
 * The public alert post. Same field order as the console formatter
 * (ILMU.md §7): verdict line, deciding numbers, remaining warnings,
 * addresses, traceability footer. Plain text — no Markdown parse mode,
 * so token names can never break rendering.
 */
export function formatTelegramAlert(ev: Evaluation): string {
  const p = ev.pool;
  const lines: string[] = [];
  lines.push(`🛰 SCOUT ALERT — ${p.name ?? p.poolAddress}`);
  lines.push(`Score ${ev.score?.total ?? "?"}/100 · threshold ${ev.alertThreshold} · all 10 gates passed`);
  lines.push(
    `Liquidity ${usd(p.reserveInUsd)} · FDV ${usd(p.fdvUsd)} · price $${p.priceUsd ?? "n/a"} · created ${p.poolCreatedAt ?? "n/a"}`,
  );
  for (const g of ev.gates) {
    lines.push(`${g.pass ? "✅" : "❌"} ${g.gate} ${g.name}: ${g.reason}`);
  }
  if (ev.score) {
    for (const w of ev.score.warnings) lines.push(`⚠️ ${w}`);
  }
  lines.push(`Pool: ${p.poolAddress}`);
  if (p.baseTokenAddress) lines.push(`Token: ${p.baseTokenAddress}`);
  lines.push(`Chart: https://www.geckoterminal.com/solana/pools/${p.poolAddress}`);
  lines.push("This alert will be re-checked at +1h and graded at +24h, in public, by the definitions in GRADING.md.");
  lines.push("Not financial advice. Data by CoinGecko API");
  return lines.join("\n");
}

/**
 * The accountability post for a due re-check. +1h posts are snapshots
 * (no grade, per GRADING.md); +24h posts carry the grade — including
 * MISS and RUG-CAUGHT, which are posted with the same prominence as HIT.
 */
export function formatTelegramVerdict(record: EvaluationRecord, recheck: RecheckRecord): string {
  const ev = record.evaluation;
  const base = record.baseline;
  const lines: string[] = [];
  const title = ev.pool.name ?? ev.pool.poolAddress;
  if (recheck.horizon === "+1h") {
    lines.push(`⏱ +1H CHECK — ${title}`);
  } else if (recheck.grade === "RUG-CAUGHT") {
    lines.push(`🎯 RUG CAUGHT — ${title} (a pool the Scout rejected)`);
  } else {
    lines.push(`📋 +24H VERDICT — ${title}: ${recheck.grade ?? "UNGRADED"}`);
  }
  lines.push(
    `Liquidity ${usd(base.reserveInUsd)} → ${usd(recheck.reserveInUsd)} (${pctChange(base.reserveInUsd, recheck.reserveInUsd)})` +
      ` · price $${base.priceUsd ?? "n/a"} → $${recheck.priceUsd ?? "n/a"} (${pctChange(base.priceUsd, recheck.priceUsd)})`,
  );
  if (ev.decision === "alert") {
    lines.push(`Alert score was ${ev.score?.total ?? "?"}/100 at ${ev.evaluatedAt}.`);
  } else {
    const failed = ev.gates.filter((g) => !g.pass).map((g) => g.gate).join(", ");
    lines.push(`Rejected at screen for gate(s): ${failed || "score below threshold"}.`);
  }
  lines.push(`Pool: ${ev.pool.poolAddress}`);
  lines.push("Graded by the definitions published in GRADING.md before the first alert. Data by CoinGecko API");
  return lines.join("\n");
}

// --- Phase 2: bot command replies (/screen, /why) ---

/**
 * The /screen reply: one pool, on demand, full per-gate verdict. Same
 * anatomy as the alert post, but the decision line reflects the on-demand
 * screen (a rejected pool is the common case and is shown in full —
 * the gates that killed it are the answer, not an error).
 */
export function formatTelegramScreen(ev: Evaluation): string {
  const p = ev.pool;
  const lines: string[] = [];
  const title = p.name ?? p.poolAddress;
  if (ev.decision === "alert") {
    lines.push(`🛰 SCREEN — ${title}: WOULD ALERT — score ${ev.score?.total ?? "?"}/100 (threshold ${ev.alertThreshold})`);
  } else if (!ev.gatesPassed) {
    const failed = ev.gates.filter((g) => !g.pass).map((g) => g.gate).join(", ");
    lines.push(`🛰 SCREEN — ${title}: REJECTED — failed gate(s): ${failed}`);
  } else {
    lines.push(`🛰 SCREEN — ${title}: REJECTED — score ${ev.score?.total ?? "?"}/100 below threshold ${ev.alertThreshold}`);
  }
  lines.push(
    `Liquidity ${usd(p.reserveInUsd)} · FDV ${usd(p.fdvUsd)} · price $${p.priceUsd ?? "n/a"} · created ${p.poolCreatedAt ?? "n/a"}`,
  );
  for (const g of ev.gates) {
    lines.push(`${g.pass ? "✅" : "❌"} ${g.gate} ${g.name}: ${g.reason}`);
  }
  if (ev.score) {
    for (const c of ev.score.components) {
      lines.push(`  score ${c.component}: ${c.points}/${c.maxPoints} — ${c.detail}`);
    }
    for (const w of ev.score.warnings) {
      lines.push(`⚠️ ${w}`);
    }
  }
  lines.push(`Pool: ${p.poolAddress}`);
  if (p.baseTokenAddress) lines.push(`Token: ${p.baseTokenAddress}`);
  lines.push(`Chart: https://www.geckoterminal.com/solana/pools/${p.poolAddress}`);
  lines.push("Screened on demand via /screen; the evaluation is recorded in the public ledger. Data by CoinGecko API");
  return lines.join("\n");
}

/**
 * The /why reply: the full reasoning behind one ledger evaluation —
 * gates, score decomposition, and where its +1h/+24h grading stands.
 * Pending re-checks are stated as pending with their due time; nothing
 * is presented as graded before the RecheckRecord exists.
 */
export function formatTelegramWhy(record: EvaluationRecord, rechecks: RecheckRecord[]): string {
  const ev = record.evaluation;
  const p = ev.pool;
  const lines: string[] = [];
  const title = p.name ?? p.poolAddress;
  lines.push(`🧭 WHY — ${title}`);
  if (ev.decision === "alert") {
    lines.push(`Decision: ALERTED at ${ev.evaluatedAt} — score ${ev.score?.total ?? "?"}/100, threshold ${ev.alertThreshold}, all gates passed.`);
  } else {
    const failed = ev.gates.filter((g) => !g.pass).map((g) => g.gate).join(", ");
    lines.push(
      `Decision: REJECTED at ${ev.evaluatedAt} — ${failed ? `failed gate(s): ${failed}.` : `score ${ev.score?.total ?? "?"} below threshold ${ev.alertThreshold}.`}`,
    );
  }
  lines.push(`Baseline at decision: liquidity ${usd(record.baseline.reserveInUsd)} · price $${record.baseline.priceUsd ?? "n/a"}`);
  lines.push("Gates:");
  for (const g of ev.gates) {
    lines.push(`${g.pass ? "✅" : "❌"} ${g.gate} ${g.name}: ${g.reason}`);
  }
  if (ev.score) {
    lines.push(`Score decomposition (total ${ev.score.total}/100):`);
    for (const c of ev.score.components) {
      lines.push(`  ${c.component}: ${c.points}/${c.maxPoints} — ${c.detail}`);
    }
    for (const w of ev.score.warnings) {
      lines.push(`⚠️ ${w}`);
    }
  } else {
    lines.push("Score: none — scores are computed only for pools that pass all 10 gates.");
  }
  lines.push("Grading status:");
  if (record.rechecks.length === 0) {
    lines.push(
      record.rejectSampled
        ? "  Sampled for the rugs-caught cohort, but no re-check was scheduled."
        : "  No re-checks scheduled (alerts are always re-checked; rejections only when sampled for the rugs-caught cohort).",
    );
  }
  for (const sched of record.rechecks) {
    const done = rechecks.find((r) => r.evaluationId === ev.id && r.horizon === sched.horizon);
    if (done) {
      lines.push(
        `  ${sched.horizon}: checked at ${done.checkedAt} — liquidity ${usd(done.reserveInUsd)}, price $${done.priceUsd ?? "n/a"}` +
          (done.grade ? ` — grade ${done.grade}` : " (snapshot; grades are assigned at +24h)"),
      );
    } else {
      lines.push(`  ${sched.horizon}: pending — due ${sched.dueAt}, not yet checked.`);
    }
  }
  if (ev.decision === "reject" && !record.rejectSampled) {
    lines.push("  This rejection was not in the deterministic rug-caught sample, so it carries no +24h grade.");
  }
  lines.push(`Pool: ${p.poolAddress}`);
  lines.push(`Ledger evaluation ${ev.id}. Grades follow GRADING.md, published before the first alert. Data by CoinGecko API`);
  return lines.join("\n");
}
