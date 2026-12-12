import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeScore, type ScoringContext } from "../src/scoring.js";
import type { PoolSnapshot, TokenInfo } from "../src/types.js";

const pool: PoolSnapshot = {
  poolAddress: "PoolSynthetic111",
  name: "SYN / SOL",
  baseTokenAddress: "MintSynthetic111",
  quoteTokenAddress: "So11111111111111111111111111111111111111112",
  dexId: "raydium",
  poolCreatedAt: "2026-12-01T00:00:00Z",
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

function scoreCtx(partial: Partial<ScoringContext>): ScoringContext {
  return {
    pool,
    token,
    resolvedLockedPct: 92,
    resolvedTop10Pct: 18,
    earlyBuyers: { distinctEarlyBuyers: 8, top3EarlyBuyShare: 0.35, earlyBuyVolumeUsd: 100, tradesConsidered: 8 },
    trending: true,
    holderGrowthPct: null,
    ...partial,
  };
}

const comp = (s: ReturnType<typeof computeScore>, name: string) =>
  s.components.find((c) => c.component === name)!;

describe("published scoring formula (ILMU.md §3.2)", () => {
  it("computes the documented component values and total", () => {
    const s = computeScore(scoreCtx({}));
    assert.equal(comp(s, "Liquidity depth").points, 18.6); // log-scaled, $200k of the $10k..$250k range
    assert.equal(comp(s, "LP immobilisation quality").points, 13.8); // 92% of 15
    assert.equal(comp(s, "Distribution health").points, 12.3); // 15 * (1 - 0.18)
    assert.equal(comp(s, "Real-demand quality").points, 13.6); // 96 unique buyers, 70% buy share, no wash discount
    assert.equal(comp(s, "Momentum").points, 7.8); // h1 +45%, m5 +12%, trending
    assert.equal(comp(s, "Info / social completeness").points, 3.8); // info 60 -> 1.8, + website/X/Telegram
    assert.equal(comp(s, "Bundle variance modifier").points, -1.9); // 35% early concentration
    assert.equal(comp(s, "First-block load modifier").points, -2.0); // 8 distinct early buyers
    assert.equal(s.total, 66);
  });

  it("bundle share is a published variance warning, never a silent kill", () => {
    const s = computeScore(scoreCtx({}));
    assert.equal(s.warnings.length, 1);
    assert.match(s.warnings[0], /variance warning, not a rug verdict/);
    const calm = computeScore(
      scoreCtx({ earlyBuyers: { distinctEarlyBuyers: 4, top3EarlyBuyShare: 0.1, earlyBuyVolumeUsd: 50, tradesConsidered: 4 } }),
    );
    assert.equal(comp(calm, "Bundle variance modifier").points, 0);
    assert.equal(calm.warnings.length, 0);
  });

  it("first-block load: >=20 distinct creation-block buyers takes the full -10 and warns", () => {
    const s = computeScore(
      scoreCtx({ earlyBuyers: { distinctEarlyBuyers: 22, top3EarlyBuyShare: 0.3, earlyBuyVolumeUsd: 500, tradesConsidered: 22 } }),
    );
    assert.equal(comp(s, "First-block load modifier").points, -10);
    assert.ok(s.warnings.some((w) => w.includes("74.6%")));
    const few = computeScore(
      scoreCtx({ earlyBuyers: { distinctEarlyBuyers: 3, top3EarlyBuyShare: 0.3, earlyBuyVolumeUsd: 30, tradesConsidered: 3 } }),
    );
    assert.equal(comp(few, "First-block load modifier").points, 0);
  });

  it("liquidity depth saturates at ~$250k and starts at 0 at the $10k floor", () => {
    const at = (reserve: number) =>
      comp(computeScore(scoreCtx({ pool: { ...pool, reserveInUsd: reserve } })), "Liquidity depth").points;
    assert.equal(at(10_000), 0);
    assert.equal(at(250_000), 20);
    assert.equal(at(1_000_000), 20);
  });

  it("total is clamped to 0..100", () => {
    const s = computeScore(scoreCtx({}));
    assert.ok(s.total >= 0 && s.total <= 100);
    const dead = computeScore(
      scoreCtx({
        pool: { ...pool, reserveInUsd: 10_000, priceChangePct: { m5: -50, h1: -80 }, transactions: { h1: { buys: 30, sells: 900, buyers: 15, sellers: 400 } } },
        resolvedLockedPct: 50,
        resolvedTop10Pct: 50,
        trending: false,
      }),
    );
    assert.ok(dead.total < 30);
  });

  it("missing data scores 0 per component instead of inventing values", () => {
    const s = computeScore(
      scoreCtx({ pool: { ...pool, reserveInUsd: null, transactions: {} }, resolvedLockedPct: null, resolvedTop10Pct: null, token: null, earlyBuyers: null }),
    );
    assert.equal(comp(s, "Liquidity depth").points, 0);
    assert.equal(comp(s, "LP immobilisation quality").points, 0);
    assert.equal(comp(s, "Distribution health").points, 0);
    assert.equal(comp(s, "Real-demand quality").points, 0);
    assert.equal(comp(s, "Bundle variance modifier").points, 0);
  });
});
