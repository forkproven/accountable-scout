/**
 * Threshold-decision decomposition probe (5 Dec 2026).
 *
 * The 24h survivor measurement (scripts/survivor-measure.ts) completed 16
 * full evaluations with 0 gate survivors, but it logged only pass/fail per
 * gate, and it fetched RugCheck only when G10 was the sole blocker — so
 * its G6/G10 "failures" cannot be decomposed into *measured* failures vs
 * *unverified* failures (gate fact unavailable -> does not pass, per spec).
 *
 * This probe re-runs the runner's exact sampling + payload pre-gates on
 * the live firehose, then evaluates each pre-gate survivor TWICE:
 *   pass A — rugcheck: null (runner-equivalent), and
 *   pass B — RugCheck fetched unconditionally (production-path-equivalent,
 *            matching src/index.ts, which always fetches the report).
 * Full gate values + reasons are logged for both passes, so the threshold
 * decision (THRESHOLD-DECISION-2026-12-05.md) can state exactly which
 * gates kill on measured facts and which were killing on missing data.
 *
 * Output: data/threshold-probe-2026-12-05.jsonl (append-only).
 * Run: NODE_USE_ENV_PROXY=1 npx tsx scripts/threshold-probe.ts
 * Env: SCOUT_PROBE_TARGET_EVALS (default 10), SCOUT_PROBE_MAX_ROUNDS (default 6)
 */
import { appendFileSync, mkdirSync } from "node:fs";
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

const TARGET_EVALS = Math.max(1, Number(process.env.SCOUT_PROBE_TARGET_EVALS ?? 10));
const MAX_ROUNDS = Math.max(1, Number(process.env.SCOUT_PROBE_MAX_ROUNDS ?? 12));
const TARGET_AGES_MIN = [15, 45, 90, 180, 300];
const MAX_SAMPLE_PAGE = 1000;
const OUT_PATH = resolve(process.cwd(), "./data/threshold-probe-2026-12-05.jsonl");
mkdirSync(dirname(OUT_PATH), { recursive: true });

function logLine(obj: Record<string, unknown>): void {
  appendFileSync(OUT_PATH, JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n");
}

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

const gateDigest = (ev: ReturnType<typeof evaluatePool>) =>
  ev.gates.map((g) => ({ gate: g.gate, pass: g.pass, value: g.value, reason: g.reason }));

async function main(): Promise<void> {
  const seen = new Set<string>();
  let evaluated = 0;
  let rounds = 0;
  logLine({ kind: "probe-start", mode: cg.mode, preset: config.preset, targetEvals: TARGET_EVALS });
  while (evaluated < TARGET_EVALS && rounds < MAX_ROUNDS) {
    rounds++;
    let first: Awaited<ReturnType<typeof cg.getMegafilter>>;
    try {
      first = await cg.getMegafilter({ page: 1 });
    } catch (err) {
      // Egress flaps: log, back off, and let the next round try again.
      logLine({ kind: "error", stage: "round-fetch", round: rounds, error: String(err).slice(0, 200) });
      console.log(`round ${rounds}: megafilter fetch failed (${String(err).slice(0, 80)}); backing off 60s`);
      if (rounds < MAX_ROUNDS) await new Promise((r) => setTimeout(r, 60_000));
      continue;
    }
    const now = new Date();
    const agesMin = first.pools
      .map((p) => (p.poolCreatedAt ? (now.getTime() - Date.parse(p.poolCreatedAt)) / 60_000 : NaN))
      .filter(Number.isFinite);
    const span = agesMin.length >= 2 ? Math.max(...agesMin) - Math.min(...agesMin) : NaN;
    const minutesPerPage = Number.isFinite(span) && span >= 0.05 ? span : 0.6;
    const pageSet = new Set<number>([1]);
    for (const target of TARGET_AGES_MIN) {
      pageSet.add(Math.min(MAX_SAMPLE_PAGE, Math.max(2, Math.round(target / minutesPerPage))));
    }
    const byAddress = new Map<string, PoolSnapshot>();
    for (const p of first.pools) byAddress.set(p.poolAddress, p);
    for (const page of [...pageSet].sort((a, b) => a - b).slice(1)) {
      const { pools: more } = await cg.getMegafilter({ page });
      for (const p of more) if (!byAddress.has(p.poolAddress)) byAddress.set(p.poolAddress, p);
    }
    let roundFresh = 0;
    let roundPreRejected = 0;
    for (const pool of byAddress.values()) {
      if (evaluated >= TARGET_EVALS) break;
      if (seen.has(pool.poolAddress)) continue;
      seen.add(pool.poolAddress);
      roundFresh++;
      if (!preGate(pool, now).pass) {
        roundPreRejected++;
        continue;
      }
      try {
        const { pool: fullPool, raw: poolRaw } = await cg.getPool(pool.poolAddress);
        const tokenAddr = fullPool.baseTokenAddress;
        const [tokenRes, tradesRes, rugcheck] = await Promise.all([
          tokenAddr ? cg.getTokenInfo(tokenAddr) : Promise.resolve(null),
          cg.getPoolTrades(pool.poolAddress),
          tokenAddr ? rc.getReport(tokenAddr) : Promise.resolve(null),
        ]);
        const baseInput = {
          pool: fullPool,
          token: tokenRes?.token ?? null,
          trades: tradesRes.trades,
          sourceHashes: {
            pool: hashPayload(poolRaw),
            ...(tokenRes ? { tokenInfo: hashPayload(tokenRes.raw) } : {}),
            trades: hashPayload(tradesRes.raw),
          },
        };
        const evA = evaluatePool({ ...baseInput, rugcheck: null }, config);
        const evB = evaluatePool({ ...baseInput, rugcheck }, config);
        evaluated++;
        logLine({
          kind: "probe-evaluation",
          poolAddress: pool.poolAddress,
          tokenAddress: tokenAddr,
          rugcheckFetched: rugcheck !== null,
          rugcheckSummary: rugcheck
            ? {
                lpLockedPct: rugcheck.lpLockedPct,
                top10SharePct: rugcheck.top10SharePct,
                creatorTokens: rugcheck.creatorTokens.length,
                ruggedPriors: rugcheck.creatorTokens.filter((t) => t.rugged).length,
                riskNames: rugcheck.risks.map((r) => r.name),
              }
            : null,
          passA_runnerEquivalent: {
            gatesPassed: evA.gatesPassed,
            failed: evA.gates.filter((g) => !g.pass).map((g) => g.gate),
            gates: gateDigest(evA),
          },
          passB_withRugcheck: {
            gatesPassed: evB.gatesPassed,
            failed: evB.gates.filter((g) => !g.pass).map((g) => g.gate),
            score: evB.score?.total ?? null,
            decision: evB.decision,
            gates: gateDigest(evB),
          },
        });
        console.log(
          `eval ${evaluated}: A failed=[${evA.gates.filter((g) => !g.pass).map((g) => g.gate)}] ` +
            `B failed=[${evB.gates.filter((g) => !g.pass).map((g) => g.gate)}] score=${evB.score?.total ?? "n/a"}`,
        );
      } catch (err) {
        logLine({ kind: "error", poolAddress: pool.poolAddress, error: String(err).slice(0, 300) });
        console.log(`eval error for ${pool.poolAddress}: ${String(err).slice(0, 120)}`);
      }
    }
    logLine({ kind: "probe-round", round: rounds, fresh: roundFresh, preRejected: roundPreRejected, evaluatedTotal: evaluated });
    console.log(`round ${rounds}: fresh=${roundFresh} preRejected=${roundPreRejected} evaluatedTotal=${evaluated}`);
    if (evaluated < TARGET_EVALS && rounds < MAX_ROUNDS) {
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }
  logLine({ kind: "probe-end", rounds, evaluated });
  console.log(`done: ${evaluated} evaluations in ${rounds} rounds`);
}

await main();
