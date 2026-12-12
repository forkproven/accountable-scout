/**
 * 24h gate-survivor measurement (ILMU.md §9: "measure real survivor rate
 * through gates G1–G10 for 24 h before fixing the alert threshold").
 *
 * Each cycle samples Solana pools from Megafilter across the whole G9 age
 * window (5min–6h): page 1 (the freshest 20) plus pages at depths chosen
 * from the current pool-creation rate to land near target ages of
 * 15/45/90/180/300 minutes. (Sampling page 1 alone judged pools ~1 minute
 * old, which can never pass G9 — the pre-2026-12-04 rows are an
 * instant-reject census, not a survivor measurement.) The payload-only
 * gates (G9 age, G5 liquidity, G8 activity) run as a zero-cost pre-filter,
 * and the full G1–G10 evaluation runs only on pre-gate survivors
 * (RugCheck fetched only for finalists, per the G10 pattern).
 * Every observation is appended to data/survivor-measurement.jsonl:
 *   {"kind":"run-start"|"cycle"|"screened"|"evaluation"|"error"|"run-end", ...}
 * The alert threshold is NOT touched by this script — it only measures how
 * many pools would alert at the published candidate thresholds (65 / 75).
 *
 * Run detached:
 *   NODE_USE_ENV_PROXY=1 nohup setsid npx tsx scripts/survivor-measure.ts \
 *     >> data/survivor-measure.log 2>&1 &
 * Env: SCOUT_MEASURE_CYCLE_MIN (default 15), SCOUT_MEASURE_HOURS (default 24),
 *      SCOUT_MEASURE_PATH (default ./data/survivor-measurement.jsonl)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { CoinGeckoClient, hashPayload } from "../src/client.js";
import { RugCheckClient } from "../src/rugcheck.js";
import { evaluatePool } from "../src/screen.js";
import type { PoolSnapshot } from "../src/types.js";

loadDotEnv();
const config = loadConfig();
const cg = new CoinGeckoClient(config);
const rc = new RugCheckClient();

const CYCLE_MS = Math.max(1, Number(process.env.SCOUT_MEASURE_CYCLE_MIN ?? 15)) * 60_000;
const RUN_MS = Math.max(0.1, Number(process.env.SCOUT_MEASURE_HOURS ?? 24)) * 3_600_000;
/** Target pool ages (minutes) sampled each cycle, spread across the G9 window. */
const TARGET_AGES_MIN = [15, 45, 90, 180, 300];
const MAX_SAMPLE_PAGE = 1000;
const OUT_PATH = resolve(process.cwd(), process.env.SCOUT_MEASURE_PATH ?? "./data/survivor-measurement.jsonl");
mkdirSync(dirname(OUT_PATH), { recursive: true });

function logLine(obj: Record<string, unknown>): void {
  appendFileSync(OUT_PATH, JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n");
}

/** Rebuild the seen-set from the log so a restart never re-measures a pool. */
function loadSeen(): Set<string> {
  const seen = new Set<string>();
  if (!existsSync(OUT_PATH)) return seen;
  for (const line of readFileSync(OUT_PATH, "utf8").split("\n")) {
    try {
      const o = JSON.parse(line);
      if (typeof o.poolAddress === "string") seen.add(o.poolAddress);
    } catch { /* torn line — skip */ }
  }
  return seen;
}

/** Payload-only pre-gates: G9 (age 5min–6h), G5 (reserve floor), G8 (h1 activity). */
function preGate(pool: PoolSnapshot, now: Date): { pass: boolean; failed: string[] } {
  const failed: string[] = [];
  const created = pool.poolCreatedAt ? Date.parse(pool.poolCreatedAt) : NaN;
  const ageMin = Number.isFinite(created) ? (now.getTime() - created) / 60_000 : NaN;
  if (!Number.isFinite(ageMin) || ageMin < 5 || ageMin > 360) failed.push("G9");
  if (pool.reserveInUsd === null || pool.reserveInUsd < config.liquidityFloorUsd) failed.push("G5");
  const h1 = pool.transactions.h1;
  if (!h1 || h1.buys === null || h1.buyers === null || h1.buys < 30 || h1.buyers < 15) failed.push("G8");
  return { pass: failed.length === 0, failed };
}

async function fullEvaluation(poolAddr: string) {
  const { pool, raw: poolRaw } = await cg.getPool(poolAddr);
  const tokenAddr = pool.baseTokenAddress;
  const [tokenRes, tradesRes] = await Promise.all([
    tokenAddr ? cg.getTokenInfo(tokenAddr) : Promise.resolve(null),
    cg.getPoolTrades(poolAddr),
  ]);
  const baseInput = {
    pool,
    token: tokenRes?.token ?? null,
    trades: tradesRes.trades,
    sourceHashes: {
      pool: hashPayload(poolRaw),
      ...(tokenRes ? { tokenInfo: hashPayload(tokenRes.raw) } : {}),
      trades: hashPayload(tradesRes.raw),
    },
  };
  let ev = evaluatePool({ ...baseInput, rugcheck: null }, config);
  // Finalist pattern: only spend a RugCheck call when G10 is the sole blocker.
  const blockers = ev.gates.filter((g) => !g.pass);
  if (tokenAddr && blockers.length > 0 && blockers.every((g) => g.gate === "G10")) {
    const rugcheck = await rc.getReport(tokenAddr);
    if (rugcheck) ev = evaluatePool({ ...baseInput, rugcheck }, config);
  }
  return ev;
}

async function cycle(seen: Set<string>): Promise<void> {
  const requestsBefore = cg.requestLog.length;
  const first = await cg.getMegafilter({ page: 1 });
  const now = new Date();
  // Estimate how much pool-creation time one page (20 pools) spans, from
  // page 1's own age spread; fall back to the ~0.6 min/page observed live.
  // Target-age pages are derived from this rate, so the sample keeps
  // landing inside the G9 window as the creation rate drifts.
  const agesMin = first.pools
    .map((p) => (p.poolCreatedAt ? (now.getTime() - Date.parse(p.poolCreatedAt)) / 60_000 : NaN))
    .filter(Number.isFinite);
  const span = agesMin.length >= 2 ? Math.max(...agesMin) - Math.min(...agesMin) : NaN;
  const minutesPerPage = Number.isFinite(span) && span >= 0.05 ? span : 0.6;
  const pageSet = new Set<number>([1]);
  for (const target of TARGET_AGES_MIN) {
    pageSet.add(Math.min(MAX_SAMPLE_PAGE, Math.max(2, Math.round(target / minutesPerPage))));
  }
  const sampledPages = [...pageSet].sort((a, b) => a - b);
  const byAddress = new Map<string, PoolSnapshot>();
  for (const p of first.pools) byAddress.set(p.poolAddress, p);
  for (const page of sampledPages.slice(1)) {
    const { pools: more } = await cg.getMegafilter({ page });
    for (const p of more) if (!byAddress.has(p.poolAddress)) byAddress.set(p.poolAddress, p);
  }
  const pools = [...byAddress.values()];
  let fresh = 0, preRejected = 0, evaluated = 0, survivors = 0, wouldAlert65 = 0, wouldAlert75 = 0;
  for (const pool of pools) {
    if (seen.has(pool.poolAddress)) continue;
    seen.add(pool.poolAddress);
    fresh++;
    const pre = preGate(pool, now);
    if (!pre.pass) {
      preRejected++;
      logLine({
        kind: "screened", poolAddress: pool.poolAddress, tokenAddress: pool.baseTokenAddress,
        outcome: "pre-gate-reject", failedGates: pre.failed,
        reserveInUsd: pool.reserveInUsd, poolCreatedAt: pool.poolCreatedAt,
      });
      continue;
    }
    try {
      const ev = await fullEvaluation(pool.poolAddress);
      evaluated++;
      if (ev.gatesPassed) survivors++;
      if (ev.score && ev.score.total >= 65) wouldAlert65++;
      if (ev.score && ev.score.total >= 75) wouldAlert75++;
      logLine({
        kind: "evaluation", poolAddress: pool.poolAddress, tokenAddress: pool.baseTokenAddress,
        evaluationId: ev.id, gatesPassed: ev.gatesPassed,
        gates: ev.gates.map((g) => ({ gate: g.gate, pass: g.pass })),
        score: ev.score?.total ?? null,
        wouldAlertAt65: (ev.score?.total ?? -1) >= 65,
        wouldAlertAt75: (ev.score?.total ?? -1) >= 75,
        reserveInUsd: pool.reserveInUsd, poolCreatedAt: pool.poolCreatedAt,
      });
    } catch (err) {
      logLine({ kind: "error", poolAddress: pool.poolAddress, stage: "evaluation", error: String(err).slice(0, 300) });
    }
  }
  logLine({
    kind: "cycle", fresh, preRejected, evaluated, survivors, wouldAlert65, wouldAlert75,
    sampledPages, minutesPerPage: Math.round(minutesPerPage * 100) / 100,
    requestsThisCycle: cg.requestLog.length - requestsBefore, mode: cg.mode,
  });
}

async function main(): Promise<void> {
  const seen = loadSeen();
  logLine({
    kind: "run-start", pid: process.pid, mode: cg.mode,
    cycleMinutes: CYCLE_MS / 60_000, plannedHours: RUN_MS / 3_600_000,
    preset: config.preset, liquidityFloorUsd: config.liquidityFloorUsd,
    alreadySeen: seen.size,
  });
  const deadline = Date.now() + RUN_MS;
  for (;;) {
    try {
      await cycle(seen);
    } catch (err) {
      logLine({ kind: "error", stage: "cycle", error: String(err).slice(0, 300) });
    }
    if (Date.now() + CYCLE_MS > deadline) break;
    await new Promise((r) => setTimeout(r, CYCLE_MS));
  }
  logLine({ kind: "run-end", pid: process.pid, totalRequests: cg.requestLog.length });
}

await main();
