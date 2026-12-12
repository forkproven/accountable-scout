import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gradeAlert, gradeReject, isRugged, isSampledReject, Ledger } from "../src/ledger.js";
import { buildEvaluationRecord, buildRecheckRecord, computeEarlyBuyerStats, evaluatePool } from "../src/screen.js";
import { loadConfig } from "../src/config.js";
import type { Evaluation, EvaluationRecord, PoolSnapshot, TokenInfo, Trade } from "../src/types.js";
import type { RugCheckReport } from "../src/rugcheck.js";

const config = loadConfig({});

describe("grading definitions (GRADING.md)", () => {
  const base = { priceUsd: 1.0, reserveInUsd: 100_000 };
  it("HIT: reserve >= 50% retained and price >= alert price at +24h", () => {
    assert.equal(gradeAlert(base, 1.2, 90_000), "HIT");
    assert.equal(gradeAlert(base, 1.0, 50_000), "HIT");
  });
  it("MISS: an alerted pool that rugs within 24h", () => {
    assert.equal(gradeAlert(base, 0.1, 15_000), "MISS"); // reserve -85%
    assert.equal(gradeAlert(base, 0.1, 500), "MISS"); // reserve < $1,000
  });
  it("FLAT: alive but down — published as its own bucket, never dropped", () => {
    assert.equal(gradeAlert(base, 0.5, 90_000), "FLAT"); // price halved, liquidity intact
    assert.equal(gradeAlert(base, 2.0, 40_000), "FLAT"); // price doubled, reserve at 40% (< 50% HIT bar, above rug line)
    assert.equal(gradeAlert(base, null, null), "FLAT"); // data unavailable
  });
  it("RUG-CAUGHT applies the same rug test to the rejected cohort", () => {
    assert.equal(gradeReject(base, 10_000), "RUG-CAUGHT");
    assert.equal(gradeReject(base, 90_000), "FLAT");
  });
  it("rug test boundaries: -80% exactly counts; $1,000 exactly does not", () => {
    assert.equal(isRugged(100_000, 20_000), true);
    assert.equal(isRugged(null, 1_000), false);
    assert.equal(isRugged(null, 999), true);
  });
});

describe("reject sampling (deterministic, published 20%)", () => {
  it("is stable for the same id", () => {
    assert.equal(isSampledReject("eval-abc", 20), isSampledReject("eval-abc", 20));
  });
  it("samples roughly 20% over 1000 ids", () => {
    let n = 0;
    for (let i = 0; i < 1000; i++) if (isSampledReject(`eval-${i}`, 20)) n++;
    assert.ok(n >= 100 && n <= 300, `sampled ${n}/1000`);
  });
});

// --- pipeline integration: synthetic survivor through evaluatePool ---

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
const volumes = [20, 15, 10, 11, 11, 11, 11, 11]; // sums to 100; top-3 = 46
const trades: Trade[] = volumes.map((v, i) => ({
  blockTimestamp: "2026-12-01T00:00:10Z",
  kind: "buy",
  fromAddress: `Wallet${i + 1}`,
  volumeInUsd: v,
}));

describe("computeEarlyBuyerStats", () => {
  it("counts distinct first-minute buyers and top-3 concentration", () => {
    const s = computeEarlyBuyerStats(trades, CREATED);
    assert.equal(s?.distinctEarlyBuyers, 8);
    assert.ok(Math.abs((s?.top3EarlyBuyShare ?? 0) - 0.46) < 1e-9);
  });
  it("ignores sells and trades after the first minute", () => {
    const extra: Trade[] = [
      { blockTimestamp: "2026-12-01T00:00:20Z", kind: "sell", fromAddress: "Wallet9", volumeInUsd: 999 },
      { blockTimestamp: "2026-12-01T00:05:00Z", kind: "buy", fromAddress: "Wallet9", volumeInUsd: 999 },
    ];
    const s = computeEarlyBuyerStats([...trades, ...extra], CREATED);
    assert.equal(s?.distinctEarlyBuyers, 8);
    assert.equal(s?.tradesConsidered, 8);
  });
});

describe("evaluatePool + ledger round-trip", () => {
  it("a clean survivor is alerted, recorded, scheduled, and graded HIT", () => {
    const ev = evaluatePool(
      {
        pool,
        token,
        trades,
        rugcheck,
        trendingPoolAddresses: new Set([pool.poolAddress]),
        now: new Date("2026-12-01T00:30:00Z"),
      },
      config,
    );
    assert.equal(ev.gatesPassed, true);
    assert.ok(ev.score !== null);
    assert.equal(ev.score?.total, 65); // 69.9 components, -3.2 bundle (46% concentration), -2.0 first-block (8 buyers)
    assert.equal(ev.decision, "alert");
    assert.ok((ev.score?.warnings.length ?? 0) >= 1);

    const dir = mkdtempSync(join(tmpdir(), "scout-ledger-"));
    const ledger = new Ledger(join(dir, "ledger.jsonl"));
    const record = buildEvaluationRecord(ev, config);
    assert.equal(record.rechecks.length, 2); // +1h and +24h
    assert.equal(record.baseline.reserveInUsd, 200_000);
    ledger.appendEvaluation(record);

    // Nothing due yet at screen time; both due by +25h.
    assert.equal(ledger.dueRechecks(new Date("2026-12-01T00:30:00Z")).length, 0);
    assert.equal(ledger.dueRechecks(new Date("2026-12-02T01:30:00Z")).length, 2);

    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.6, reserveInUsd: 190_000 };
    const rc = buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z"));
    assert.equal(rc.grade, "HIT");
    ledger.appendRecheck(rc);
    assert.equal(ledger.dueRechecks(new Date("2026-12-02T01:30:00Z")).length, 1); // only +1h left

    // Reload from disk: state survives, stats count the graded alert.
    const reloaded = new Ledger(join(dir, "ledger.jsonl"));
    const stats = reloaded.stats();
    assert.equal(stats.alerts, 1);
    assert.equal(stats.gradedAlerts, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.hitRate, null); // n < 30: headline rate withheld (GRADING.md)
  });

  it("a rugged re-check grades the alert as MISS", () => {
    const ev = evaluatePool(
      {
        pool,
        token,
        trades,
        rugcheck,
        trendingPoolAddresses: new Set([pool.poolAddress]),
        now: new Date("2026-12-01T00:30:00Z"),
      },
      config,
    );
    assert.equal(ev.decision, "alert");
    const record = buildEvaluationRecord(ev, config);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.01, reserveInUsd: 5_000 };
    const rc = buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z"));
    assert.equal(rc.grade, "MISS");
  });
});

describe("headline-rate rule (n >= 30)", () => {
  function fakeRecord(id: string, decision: "alert" | "reject", sampled = false): EvaluationRecord {
    const ev: Evaluation = {
      id,
      evaluatedAt: "2026-12-01T00:00:00Z",
      network: "solana",
      pool: { ...pool, poolAddress: `Pool-${id}` },
      token: null,
      gates: [],
      gatesPassed: decision === "alert",
      score: null,
      decision,
      alertThreshold: 65,
      sourceHashes: {},
      earlyBuyers: null,
    };
    return { kind: "evaluation", evaluation: ev, baseline: { priceUsd: 1, reserveInUsd: 100_000 }, rechecks: [], rejectSampled: sampled };
  }

  it("hit rate appears only once 30 alerts are graded", () => {
    const dir = mkdtempSync(join(tmpdir(), "scout-ledger-"));
    const ledger = new Ledger(join(dir, "ledger.jsonl"));
    for (let i = 0; i < 30; i++) {
      const rec = fakeRecord(`a-${i}`, "alert");
      ledger.appendEvaluation(rec);
      const hit = i < 15;
      ledger.appendRecheck({
        kind: "recheck",
        evaluationId: rec.evaluation.id,
        horizon: "+24h",
        checkedAt: "2026-12-02T00:00:00Z",
        priceUsd: hit ? 1.1 : 0.1,
        reserveInUsd: hit ? 90_000 : 500,
        grade: hit ? "HIT" : "MISS",
      });
    }
    const stats = ledger.stats();
    assert.equal(stats.gradedAlerts, 30);
    assert.equal(stats.hitRate, 0.5);
  });
});
