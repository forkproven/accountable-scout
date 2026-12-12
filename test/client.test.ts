import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  normalizePool,
  normalizeTokenInfo,
  normalizeTrade,
} from "../src/client.js";
import { computeEarlyBuyerStats } from "../src/screen.js";

function fixture(name: string): any {
  const p = fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url));
  return JSON.parse(readFileSync(p, "utf8"));
}

describe("normalizePool (real fixtures)", () => {
  it("parses the RESCUE pool recording", () => {
    const raw = fixture("pool-rescue.json");
    const pool = normalizePool(raw.data);
    assert.equal(pool.poolAddress, "HxFPAxkomNcrKyVfKcj7JYCERaR2tuaoVzSBt9CDykJf");
    assert.equal(pool.baseTokenAddress, "DYbER338wbh5cyeiGTKfK23dqiTrDPaaSTsQ6GBPh8Hc");
    assert.equal(pool.reserveInUsd, Number(raw.data.attributes.reserve_in_usd));
    assert.ok((pool.reserveInUsd ?? 0) > 500_000);
    assert.equal(pool.transactions.h1?.buyers, 3);
    assert.equal(pool.transactions.h1?.buys, 10);
    // Recorded live: the field exists on the resource but is null for this pool.
    assert.equal(pool.lockedLiquidityPercentage, null);
    assert.equal(pool.poolCreatedAt, "2026-12-03T18:49:42Z");
  });

  it("parses the new_pools list recording (20 pools)", () => {
    const raw = fixture("new_pools.json");
    const pools = raw.data.map(normalizePool);
    assert.equal(pools.length, 20);
    assert.equal(pools[0].poolAddress, "AXxdU1v1pVCQVvKT7stSbVHq5AwQP9JJYKSAKXpnsui");
    assert.ok(pools.every((p: any) => typeof p.poolAddress === "string" && p.poolAddress.length > 0));
  });

  it("parses the FUNNY pool recording", () => {
    const pool = normalizePool(fixture("pool-funny.json").data);
    assert.equal(pool.poolAddress, "EErzDef7zb3W5pdqb7xSYdVQi2KphnpFuRdPAeikPV1a");
    assert.ok(Math.abs((pool.reserveInUsd ?? 0) - 98_229.0231) < 0.01);
  });
});

describe("normalizeTokenInfo (real fixtures)", () => {
  it("RESCUE: GeckoTerminal 'no' authorities normalise to revoked-and-known", () => {
    const token = normalizeTokenInfo(fixture("tokeninfo-rescue.json").data);
    assert.equal(token.mintAuthorityKnown, true);
    assert.equal(token.mintAuthority, null); // "no" = revoked
    assert.equal(token.freezeAuthorityKnown, true);
    assert.equal(token.freezeAuthority, null);
    assert.equal(token.isHoneypot, null); // recorded value is "unknown"
    assert.equal(token.gtScore, null); // recorded gt_score is null for this fresh token
    assert.equal(token.top10SharePct, null); // holders distribution not yet populated
    assert.equal(token.holdersCount, null);
  });

  it("FUNNY: populated gt_score and details survive normalisation", () => {
    const token = normalizeTokenInfo(fixture("tokeninfo-funny.json").data);
    assert.ok(Math.abs((token.gtScore ?? 0) - 28.467532467532468) < 1e-9);
    assert.equal(token.gtScoreDetails?.info, 60);
    assert.equal(token.gtScoreDetails?.holders, 31.25);
    assert.equal(token.websites.length, 1);
    assert.equal(token.mintAuthority, null);
  });
});

describe("normalizeTokenInfo (synthetic, CoinGecko Onchain convention per ILMU.md §1.3)", () => {
  it("address-or-null authorities and boolean honeypot", () => {
    const token = normalizeTokenInfo({
      attributes: {
        address: "MintSynthetic111",
        mint_authority: "AuthorityWallet111",
        freeze_authority: null,
        is_honeypot: true,
        gt_score: 55,
        holders: { count: 321, distribution_percentage: { top_10: 22.5, "11_20": 10, "21_40": 15, rest: 52.5 } },
      },
    });
    assert.equal(token.mintAuthority, "AuthorityWallet111");
    assert.equal(token.mintAuthorityKnown, true);
    assert.equal(token.freezeAuthority, null);
    assert.equal(token.freezeAuthorityKnown, true);
    assert.equal(token.isHoneypot, true);
    assert.equal(token.top10SharePct, 22.5);
    assert.equal(token.holdersCount, 321);
  });

  it("absent authority keys are unknown, not revoked", () => {
    const token = normalizeTokenInfo({ attributes: { address: "MintSynthetic222" } });
    assert.equal(token.mintAuthorityKnown, false);
    assert.equal(token.freezeAuthorityKnown, false);
  });
});

describe("trades + early buyer stats (real fixture)", () => {
  it("normalises the RESCUE trades recording and finds first-minute buyers", () => {
    const raw = fixture("trades-rescue.json");
    const trades = raw.data.map(normalizeTrade);
    assert.equal(trades.length, 30);
    assert.ok(trades.every((t: any) => t.blockTimestamp !== null));
    const stats = computeEarlyBuyerStats(trades, "2026-12-03T18:49:42Z");
    assert.ok(stats !== null);
    assert.ok((stats?.tradesConsidered ?? 0) >= 1);
    assert.ok((stats?.distinctEarlyBuyers ?? 0) >= 1);
  });
});
