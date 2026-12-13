import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizePool, normalizeTokenInfo } from "../src/client.js";
import { runAllGates, type GateContext } from "../src/gates.js";
import { loadConfig } from "../src/config.js";
import type { PoolSnapshot, TokenInfo } from "../src/types.js";
import type { RugCheckReport } from "../src/rugcheck.js";

function fixture(name: string): any {
  const p = fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url));
  return JSON.parse(readFileSync(p, "utf8"));
}

const config = loadConfig({});
const NOW = new Date("2026-12-03T18:55:00Z"); // ~5 min after the RESCUE pool was created

function ctx(partial: Partial<GateContext>): GateContext {
  return {
    pool: normalizePool(fixture("pool-rescue.json").data),
    token: normalizeTokenInfo(fixture("tokeninfo-rescue.json").data),
    megafilter: { noHoneypot: null, goodGtScore: null },
    rugcheck: null,
    config,
    now: NOW,
    ...partial,
  };
}

const byGate = (results: ReturnType<typeof runAllGates>, g: string) =>
  results.find((r) => r.gate === g)!;

describe("gates on the real RESCUE recording", () => {
  const results = runAllGates(ctx({}));
  it("G2/G3 pass: both authorities recorded revoked", () => {
    assert.equal(byGate(results, "G2").pass, true);
    assert.equal(byGate(results, "G3").pass, true);
  });
  it("G1 fails closed UNVERIFIED: honeypot unreported and no Megafilter run", () => {
    const g1 = byGate(results, "G1");
    assert.equal(g1.pass, false);
    assert.match(g1.reason, /UNVERIFIED/);
  });
  it("G5 passes: reserve far above the $10k floor", () => {
    assert.equal(byGate(results, "G5").pass, true);
  });
  it("G9 passes at ~5 minutes old", () => {
    assert.equal(byGate(results, "G9").pass, true);
  });
  it("G4 fails: gt_score not yet populated (unknown never passes)", () => {
    assert.equal(byGate(results, "G4").pass, false);
  });
  it("G6 fails: locked-liquidity unknown in both sources", () => {
    const g6 = byGate(results, "G6");
    assert.equal(g6.pass, false);
    assert.match(g6.reason, /never silently passed/);
  });
  it("G7 fails: holder distribution not yet populated", () => {
    assert.equal(byGate(results, "G7").pass, false);
  });
  it("G8 fails: only 10 buys / 3 unique buyers in the first hour", () => {
    const g8 = byGate(results, "G8");
    assert.equal(g8.pass, false);
    assert.equal(g8.value, 10);
  });
  it("G10 fails closed when RugCheck is unavailable", () => {
    assert.equal(byGate(results, "G10").pass, false);
  });
});

describe("gates on the real FUNNY recording", () => {
  const results = runAllGates(
    ctx({
      pool: normalizePool(fixture("pool-funny.json").data),
      token: normalizeTokenInfo(fixture("tokeninfo-funny.json").data),
    }),
  );
  it("G4 fails: gt_score 28.47 is below the floor of 40", () => {
    const g4 = byGate(results, "G4");
    assert.equal(g4.pass, false);
    assert.ok(Math.abs((g4.value as number) - 28.4675) < 0.01);
  });
  it("G5 passes ($98k reserve), G8 fails (5 buys)", () => {
    assert.equal(byGate(results, "G5").pass, true);
    assert.equal(byGate(results, "G8").pass, false);
  });
});

// --- Synthetic branch coverage (payloads built on the documented shapes) ---

const basePool: PoolSnapshot = {
  poolAddress: "PoolSynthetic111",
  name: "SYN / SOL",
  baseTokenAddress: "MintSynthetic111",
  quoteTokenAddress: "So11111111111111111111111111111111111111112",
  dexId: "raydium",
  poolCreatedAt: "2026-12-01T00:00:00Z",
  priceUsd: 0.5,
  reserveInUsd: 120_000,
  fdvUsd: 500_000,
  marketCapUsd: null,
  lockedLiquidityPercentage: 92,
  priceChangePct: { m5: 12, h1: 45 },
  volumeUsd: { h1: 80_000 },
  transactions: { h1: { buys: 140, sells: 60, buyers: 96, sellers: 41 } },
};

const baseToken: TokenInfo = {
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

const cleanRugCheck: RugCheckReport = {
  mint: "MintSynthetic111",
  creator: "Creator111",
  lpLockedPct: 92,
  top10SharePct: 18,
  creatorTokens: [
    { mint: "OldMint1", rugged: false },
    { mint: "OldMint2", rugged: null },
  ],
  risks: [],
};

const SYN_NOW = new Date("2026-12-01T00:30:00Z"); // pool is 30 minutes old

function synCtx(partial: Partial<GateContext>): GateContext {
  return {
    pool: basePool,
    token: baseToken,
    megafilter: { noHoneypot: null, goodGtScore: null },
    rugcheck: cleanRugCheck,
    config,
    now: SYN_NOW,
    ...partial,
  };
}

describe("gates: synthetic survivor passes all 10", () => {
  it("all gates pass on a clean, documented-shape payload", () => {
    const results = runAllGates(synCtx({}));
    assert.ok(results.every((r) => r.pass), JSON.stringify(results.filter((r) => !r.pass)));
  });
});

describe("gates: individual failure branches", () => {
  it("G1 fails when is_honeypot is true", () => {
    const r = runAllGates(synCtx({ token: { ...baseToken, isHoneypot: true } }));
    assert.equal(byGate(r, "G1").pass, false);
  });
  it("G1 fails when Megafilter excluded the pool", () => {
    const r = runAllGates(synCtx({ megafilter: { noHoneypot: false, goodGtScore: null } }));
    assert.equal(byGate(r, "G1").pass, false);
  });
  it("G2 fails when the mint authority is still set", () => {
    const r = runAllGates(synCtx({ token: { ...baseToken, mintAuthority: "SomeWallet111" } }));
    assert.equal(byGate(r, "G2").pass, false);
  });
  it("G2 fails when the authority field is absent (unknown)", () => {
    const r = runAllGates(synCtx({ token: { ...baseToken, mintAuthorityKnown: false } }));
    assert.equal(byGate(r, "G2").pass, false);
  });
  it("G3 fails when the freeze authority is still set", () => {
    const r = runAllGates(synCtx({ token: { ...baseToken, freezeAuthority: "SomeWallet111" } }));
    assert.equal(byGate(r, "G3").pass, false);
  });
  it("G4 passes via the Megafilter check even with gt_score unpopulated", () => {
    const r = runAllGates(
      synCtx({ token: { ...baseToken, gtScore: null }, megafilter: { noHoneypot: null, goodGtScore: true } }),
    );
    assert.equal(byGate(r, "G4").pass, true);
  });
  it("G5 honours presets: $6k reserve passes degen, fails standard", () => {
    const pool = { ...basePool, reserveInUsd: 6_000 };
    assert.equal(byGate(runAllGates(synCtx({ pool })), "G5").pass, false);
    const degen = loadConfig({ SCOUT_PRESET: "degen" });
    assert.equal(byGate(runAllGates(synCtx({ pool, config: degen })), "G5").pass, true);
  });
  it("G6 falls back to the RugCheck cross-check when the CoinGecko field is null", () => {
    const pool = { ...basePool, lockedLiquidityPercentage: null };
    const r = runAllGates(synCtx({ pool }));
    const g6 = byGate(r, "G6");
    assert.equal(g6.pass, true);
    assert.match(g6.reason, /RugCheck cross-check/);
  });
  it("G6 fails when locked share is only 30%", () => {
    const r = runAllGates(synCtx({ pool: { ...basePool, lockedLiquidityPercentage: 30 } }));
    assert.equal(byGate(r, "G6").pass, false);
  });
  it("G7 fails when top-10 holders hold 62%", () => {
    const r = runAllGates(synCtx({ token: { ...baseToken, top10SharePct: 62 } }));
    assert.equal(byGate(r, "G7").pass, false);
  });
  it("G8 fails on unique buyers even when buy count is high", () => {
    const pool = { ...basePool, transactions: { h1: { buys: 200, sells: 50, buyers: 10, sellers: 8 } } };
    assert.equal(byGate(runAllGates(synCtx({ pool })), "G8").pass, false);
  });
  it("G9 fails at 2 minutes old and at 7 hours old", () => {
    const young = runAllGates(synCtx({ now: new Date("2026-12-01T00:02:00Z") }));
    assert.equal(byGate(young, "G9").pass, false);
    const old = runAllGates(synCtx({ now: new Date("2026-12-01T07:00:00Z") }));
    assert.equal(byGate(old, "G9").pass, false);
  });
  it("G10 fails on a RugCheck creator-history risk", () => {
    const rc: RugCheckReport = {
      ...cleanRugCheck,
      risks: [{ name: "Creator history of rugged tokens", description: "Creator has rugged tokens in the past", level: "danger" }],
    };
    assert.equal(byGate(runAllGates(synCtx({ rugcheck: rc })), "G10").pass, false);
  });
  it("G10 fails when a prior creator token is marked rugged", () => {
    const rc: RugCheckReport = {
      ...cleanRugCheck,
      creatorTokens: [{ mint: "OldMintRugged", rugged: true }],
    };
    assert.equal(byGate(runAllGates(synCtx({ rugcheck: rc })), "G10").pass, false);
  });
});
