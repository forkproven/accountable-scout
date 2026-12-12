import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { Ledger } from "../src/ledger.js";
import { countDispatches, parseMeasurement, renderStatsPage } from "../src/stats.js";
import { buildEvaluationRecord, buildRecheckRecord, evaluatePool } from "../src/screen.js";
import type { PoolSnapshot, TokenInfo, Trade } from "../src/types.js";
import type { RugCheckReport } from "../src/rugcheck.js";

const config = loadConfig({});

const MEASUREMENT = [
  JSON.stringify({ at: "2026-12-03T19:22:38Z", kind: "run-start", pid: 1 }),
  JSON.stringify({ at: "2026-12-03T19:22:39Z", kind: "screened", poolAddress: "PoolA", outcome: "pre-gate-reject", failedGates: ["G9", "G5", "G8"] }),
  JSON.stringify({ at: "2026-12-03T19:22:40Z", kind: "screened", poolAddress: "PoolB", outcome: "pre-gate-reject", failedGates: ["G5"] }),
  // A repeated line for PoolA (restart artefact) must not double-count the pool.
  JSON.stringify({ at: "2026-12-03T19:23:40Z", kind: "screened", poolAddress: "PoolA", outcome: "pre-gate-reject", failedGates: ["G9", "G5", "G8"] }),
  JSON.stringify({
    at: "2026-12-03T19:24:00Z", kind: "evaluation", poolAddress: "PoolC", gatesPassed: false, score: null,
    gates: [{ gate: "G6", pass: false }, { gate: "G7", pass: false }, { gate: "G1", pass: true }],
  }),
  JSON.stringify({
    at: "2026-12-03T19:25:00Z", kind: "evaluation", poolAddress: "PoolD", gatesPassed: true, score: 72,
    wouldAlertAt65: true, wouldAlertAt75: false,
    gates: [{ gate: "G1", pass: true }],
  }),
  JSON.stringify({ at: "2026-12-03T19:26:00Z", kind: "error", stage: "evaluation", error: "boom" }),
  '{"kind":"screened","poolAddress":"TornPool"', // torn line — skipped
].join("\n");

describe("parseMeasurement", () => {
  it("aggregates the funnel with per-gate counts and dedupes pools", () => {
    const f = parseMeasurement(MEASUREMENT);
    assert.equal(f.poolsSeen, 4);
    assert.equal(f.preGateRejects, 2);
    assert.deepEqual(f.preGateRejectsByGate, { G9: 1, G5: 2, G8: 1 });
    assert.equal(f.fullEvaluations, 2);
    assert.deepEqual(f.fullEvalFailuresByGate, { G6: 1, G7: 1 });
    assert.equal(f.survivors, 1);
    assert.equal(f.scoresRecorded, 1);
    assert.equal(f.wouldAlertAt65, 1);
    assert.equal(f.wouldAlertAt75, 0);
    assert.equal(f.errors, 1);
    assert.equal(f.firstAt, "2026-12-03T19:22:38Z");
    assert.equal(f.lastAt, "2026-12-03T19:26:00Z");
  });

  it("empty input is an honest zero funnel", () => {
    const f = parseMeasurement("");
    assert.equal(f.poolsSeen, 0);
    assert.equal(f.survivors, 0);
    assert.equal(f.firstAt, null);
  });
});

describe("countDispatches", () => {
  it("counts only real sends as sent; dry-run dispatches are separate", () => {
    const text = [
      JSON.stringify({ kind: "dispatch", surface: "alert", dryRun: false, messageId: 11 }),
      JSON.stringify({ kind: "dispatch", surface: "verdict", dryRun: false, messageId: 12 }),
      JSON.stringify({ kind: "dispatch", surface: "alert", dryRun: true, messageId: null }),
      JSON.stringify({ kind: "something-else", surface: "alert", dryRun: false }),
      "not json",
    ].join("\n");
    const d = countDispatches(text);
    assert.equal(d.alertsSent, 1);
    assert.equal(d.verdictsSent, 1);
    assert.equal(d.dryRunDispatches, 1);
    assert.deepEqual(countDispatches(""), { alertsSent: 0, verdictsSent: 0, dryRunDispatches: 0 });
  });
});

// --- page rendering, over a real Ledger ---

const CREATED = "2026-12-01T00:00:00Z";
const pool: PoolSnapshot = {
  poolAddress: "PoolSynthetic111",
  name: "SYN / SOL",
  baseTokenAddress: "MintSynthetic111",
  quoteTokenAddress: "So11111111111111111111111111111111111111112",
  dexId: "raydium",
  poolCreatedAt: CREATED,
  priceUsd: 0.5,
  reserveInUsd: 200_000,
  fdvUsd: 500_000,
  marketCapUsd: null,
  lockedLiquidityPercentage: 92,
  priceChangePct: { m5: 12, h1: 45 },
  volumeUsd: { h1: 80_000 },
  transactions: { h1: { buys: 140, sells: 60, buyers: 96, sellers: 41 } },
};
const token: TokenInfo = {
  tokenAddress: "MintSynthetic111",
  name: "Synthetic",
  symbol: "SYN",
  gtScore: 72,
  gtScoreDetails: { pool: 80, transaction: 70, creation: 60, info: 60, holders: 75 },
  mintAuthority: null,
  mintAuthorityKnown: true,
  freezeAuthority: null,
  freezeAuthorityKnown: true,
  isHoneypot: false,
  holdersCount: 1200,
  top10SharePct: 18,
  websites: ["https://example.com"],
  twitterHandle: "synthetic",
  telegramHandle: "synthetic",
};
const rugcheck: RugCheckReport = {
  mint: "MintSynthetic111",
  creator: "Creator111",
  lpLockedPct: 92,
  top10SharePct: 18,
  creatorTokens: [{ mint: "OldMint1", rugged: false }],
  risks: [],
};
const volumes = [20, 15, 10, 11, 11, 11, 11, 11];
const trades: Trade[] = volumes.map((v, i) => ({
  blockTimestamp: "2026-12-01T00:00:10Z",
  kind: "buy",
  fromAddress: `Wallet${i + 1}`,
  volumeInUsd: v,
}));

function tempLedger(): Ledger {
  const dir = mkdtempSync(join(tmpdir(), "scout-stats-"));
  return new Ledger(join(dir, "ledger.jsonl"));
}

describe("renderStatsPage", () => {
  it("renders the funnel, the grading ledger and the withheld-rate honesty", () => {
    const ledger = tempLedger();
    const ev = evaluatePool(
      { pool, token, trades, rugcheck, trendingPoolAddresses: new Set([pool.poolAddress]), now: new Date("2026-12-01T00:30:00Z") },
      config,
    );
    assert.equal(ev.decision, "alert");
    const record = buildEvaluationRecord(ev, config);
    ledger.appendEvaluation(record);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.6, reserveInUsd: 190_000 };
    ledger.appendRecheck(buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z")));

    const html = renderStatsPage({
      funnel: parseMeasurement(MEASUREMENT),
      ledgerStats: ledger.stats(),
      ledger,
      dispatches: { alertsSent: 1, verdictsSent: 1, dryRunDispatches: 3 },
      alertThreshold: 65,
      generatedAt: new Date("2026-12-05T00:00:00Z"),
    });
    assert.match(html, /Ledger records \(evaluation records \+ re-check events\)<\/td><td class="n">2/);
    assert.match(html, /Unique pool IDs evaluated<\/td><td class="n">1/);
    assert.match(html, /50.0% \(1\/2 due follow-ups completed\)/);
    assert.match(html, /Cohort note: the 3–5 Dec measurement window \(4 pools seen,/);
    assert.match(html, /Alert posts sent to Telegram<\/td><td class="n">1/);
    assert.match(html, /SYN \/ SOL/);
    assert.match(html, /ALERT · score \d+\/100/);
    assert.match(html, /\+24h: HIT/);
    assert.match(html, /withheld until 30 alerts are graded/);
    assert.match(html, /Data by CoinGecko API/);
    // Self-contained: no scripts, no external resources.
    assert.doesNotMatch(html, /<script/);
    assert.doesNotMatch(html, /<link/);
    assert.doesNotMatch(html, /src=/);
  });

  it("prints zeros as zeros and escapes attacker-controlled pool names", () => {
    const ledger = tempLedger();
    const evilPool: PoolSnapshot = { ...pool, name: "EVIL <script>alert(1)</script> / SOL" };
    const badToken: TokenInfo = { ...token, top10SharePct: 95 };
    const ev = evaluatePool(
      { pool: evilPool, token: badToken, trades, rugcheck, now: new Date("2026-12-01T00:30:00Z") },
      config,
    );
    assert.equal(ev.decision, "reject");
    ledger.appendEvaluation(buildEvaluationRecord(ev, config));
    const html = renderStatsPage({
      funnel: parseMeasurement(""),
      ledgerStats: ledger.stats(),
      ledger,
      dispatches: { alertsSent: 0, verdictsSent: 0, dryRunDispatches: 0 },
      alertThreshold: 65,
      generatedAt: new Date("2026-12-05T00:00:00Z"),
    });
    assert.match(html, /No alerts yet/);
    assert.match(html, /Unique pools fully evaluated \(all 10 gates\)<\/td><td class="n">1/);
    assert.ok(html.includes("EVIL &lt;script&gt;alert(1)&lt;/script&gt; / SOL"));
    assert.doesNotMatch(html, /<script>alert/);
  });
});
