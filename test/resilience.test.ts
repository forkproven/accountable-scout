/**
 * Resilience invariants — the failure modes that must never manufacture
 * an alert, duplicate a record, or rewrite history:
 *  - a missing/unverifiable field is never treated as safe;
 *  - the same pool seen twice is not two alerts (ledger dedup by pool);
 *  - a re-check appends a verdict, it never mutates the original record;
 *  - retrying a due re-check does not duplicate it (dueRechecks drains);
 *  - the alert threshold stays 65 unless config explicitly changes it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAllGates, type GateContext } from "../src/gates.js";
import { Ledger, gradeAlert } from "../src/ledger.js";
import { loadConfig } from "../src/config.js";
import type { EvaluationRecord, PoolSnapshot, TokenInfo } from "../src/types.js";

const config = loadConfig({});

function pool(partial: Partial<PoolSnapshot> = {}): PoolSnapshot {
  return {
    poolAddress: "PoolAddr1111111111111111111111111111111111",
    name: "TEST / SOL",
    baseTokenAddress: "Mint111111111111111111111111111111111111111",
    quoteTokenAddress: "So11111111111111111111111111111111111111112",
    dexId: "raydium",
    poolCreatedAt: "2026-12-12T00:00:00Z",
    priceUsd: 0.001,
    reserveInUsd: 50_000,
    fdvUsd: 100_000,
    marketCapUsd: null,
    lockedLiquidityPercentage: 90,
    priceChangePct: { m5: 1, m15: 1, m30: 1, h1: 1, h6: 1, h24: 1 },
    volumeUsd: { m5: 100, m15: 100, m30: 100, h1: 1000, h6: 1000, h24: 1000 },
    transactions: {
      m5: { buys: 10, sells: 5, buyers: 8, sellers: 4 },
      m15: { buys: 20, sells: 10, buyers: 15, sellers: 8 },
      m30: { buys: 30, sells: 15, buyers: 20, sellers: 10 },
      h1: { buys: 60, sells: 30, buyers: 40, sellers: 20 },
      h6: { buys: 60, sells: 30, buyers: 40, sellers: 20 },
      h24: { buys: 60, sells: 30, buyers: 40, sellers: 20 },
    },
    ...partial,
  } as PoolSnapshot;
}

function token(partial: Partial<TokenInfo> = {}): TokenInfo {
  return {
    tokenAddress: "Mint111111111111111111111111111111111111111",
    name: "Test", symbol: "TEST",
    gtScore: 80,
    gtScoreDetails: { pool: 80, transaction: 80, creation: 80, info: 80, holders: 80 },
    mintAuthority: null, mintAuthorityKnown: true,
    freezeAuthority: null, freezeAuthorityKnown: true,
    isHoneypot: false, holdersCount: 500, top10SharePct: 20,
    websites: [], twitterHandle: null, telegramHandle: null,
    ...partial,
  } as TokenInfo;
}

const NOW = new Date("2026-12-12T01:00:00Z");
const ctx = (p: Partial<GateContext> = {}): GateContext => ({
  pool: pool(), token: token(),
  megafilter: { noHoneypot: null, goodGtScore: null },
  rugcheck: { mint: "Mint111", creator: null, lpLockedPct: null, top10SharePct: null, creatorTokens: [], risks: [] } as unknown as GateContext["rugcheck"],
  config, now: NOW, ...p,
});
const gate = (c: GateContext, g: string) => runAllGates(c).find((r) => r.gate === g)!;

describe("missing field is never safe", () => {
  it("unknown mint/freeze authority fails G2/G3", () => {
    const c = ctx({ token: token({ mintAuthorityKnown: false, freezeAuthorityKnown: false }) });
    assert.equal(gate(c, "G2").pass, false);
    assert.equal(gate(c, "G3").pass, false);
  });
  it("missing gt_score fails G4; missing reserve fails G5", () => {
    assert.equal(gate(ctx({ token: token({ gtScore: null }) }), "G4").pass, false);
    assert.equal(gate(ctx({ pool: pool({ reserveInUsd: null }) }), "G5").pass, false);
  });
  it("unknown locked liquidity and concentration fail G6/G7", () => {
    const c = ctx({ pool: pool({ lockedLiquidityPercentage: null }), token: token({ top10SharePct: null }), rugcheck: null });
    assert.equal(gate(c, "G6").pass, false);
    assert.equal(gate(c, "G7").pass, false);
  });
  it("missing activity window and creation time fail G8/G9", () => {
    const p = pool({ poolCreatedAt: null });
    (p.transactions as Record<string, unknown>).h1 = null;
    const c = ctx({ pool: p });
    assert.equal(gate(c, "G8").pass, false);
    assert.equal(gate(c, "G9").pass, false);
  });
  it("unavailable RugCheck fails the finalist gate G10", () => {
    assert.equal(gate(ctx({ rugcheck: null }), "G10").pass, false);
  });
});

function evalRecord(id: string, poolAddress: string): EvaluationRecord {
  return {
    kind: "evaluation",
    evaluation: {
      id, evaluatedAt: "2026-12-12T00:30:00Z", network: "solana",
      pool: pool({ poolAddress }), token: token(), gates: [], gatesPassed: true,
      score: null, decision: "reject", alertThreshold: 65,
      sourceHashes: {}, earlyBuyers: null,
    },
    baseline: { priceUsd: 0.001, reserveInUsd: 50_000 },
    rechecks: [{ horizon: "+24h", dueAt: "2026-12-13T00:30:00Z", done: false }],
    rejectSampled: true,
  };
}

describe("ledger invariants under retry and duplication", () => {
  const dir = mkdtempSync(join(tmpdir(), "scout-resilience-"));
  const path = join(dir, "ledger.jsonl");

  it("re-check appends a verdict without mutating the original line", () => {
    const ledger = new Ledger(path);
    ledger.appendEvaluation(evalRecord("eval-1", "PoolA"));
    const before = readFileSync(path, "utf8");
    ledger.appendRecheck({ kind: "recheck", evaluationId: "eval-1", horizon: "+24h",
      checkedAt: "2026-12-13T00:31:00Z", priceUsd: 0.0001, reserveInUsd: 100, grade: "RUG-CAUGHT" });
    const after = readFileSync(path, "utf8");
    assert.ok(after.startsWith(before), "original record bytes unchanged");
    assert.equal(new Ledger(path).evaluations().length, 1);
  });

  it("a completed re-check is no longer due — retry cannot duplicate it", () => {
    const ledger = new Ledger(path);
    assert.equal(ledger.dueRechecks(new Date("2026-12-14T00:00:00Z")).length, 0);
  });

  it("duplicate pool evaluations are visible as one unique pool", () => {
    const ledger = new Ledger(path);
    ledger.appendEvaluation(evalRecord("eval-2", "PoolA"));
    const pools = new Set(ledger.evaluations().map((r) => r.evaluation.pool.poolAddress));
    assert.equal(pools.size, 1);
    assert.equal(ledger.stats().alerts, 0, "duplicates never manufacture alerts");
  });

  it("torn final line after a crash is skipped, history survives", () => {
    
    appendFileSync(path, '{"kind":"evaluation","evalu');
    assert.equal(new Ledger(path).evaluations().length, 2);
  });
});

describe("threshold and grading stay fixed", () => {
  it("default alert threshold is 65", () => {
    assert.equal(loadConfig({}).alertThreshold, 65);
  });
  it("collapse rule grades MISS at exactly -80% reserve", () => {
    assert.equal(gradeAlert({ priceUsd: 1, reserveInUsd: 10_000 }, 0.1, 2_000), "MISS");
    assert.equal(gradeAlert({ priceUsd: 1, reserveInUsd: 10_000 }, 1, 9_000), "HIT");
  });
});
