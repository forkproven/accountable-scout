/**
 * The 10 hard gates — ILMU.md §3.1, implemented exactly as specified.
 * Design rule: hard gates kill, scores rank. A gate whose fact cannot be
 * verified does NOT pass (unknown is never silently passed — ILMU.md §8);
 * the reason string always states the measured value and the threshold.
 */
import type { GateResult, PoolSnapshot, TokenInfo } from "./types.js";
import type { ScoutConfig } from "./config.js";
import type { RugCheckReport } from "./rugcheck.js";

export interface GateContext {
  pool: PoolSnapshot;
  token: TokenInfo | null;
  /** Server-side Megafilter check outcomes when Megafilter ran; null when it did not. */
  megafilter: { noHoneypot: boolean | null; goodGtScore: boolean | null };
  /** RugCheck enrichment; null when unavailable or not run. */
  rugcheck: RugCheckReport | null;
  config: ScoutConfig;
  now: Date;
}

const pct = (n: number) => n > 0 && n < 0.05 ? "<0.1% (measured, not missing)" : `${n.toFixed(1)}%`;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export function gateG1Honeypot(ctx: GateContext): GateResult {
  const hp = ctx.token?.isHoneypot ?? null;
  const mega = ctx.megafilter.noHoneypot;
  if (hp === true) {
    return { gate: "G1", name: "Honeypot", pass: false, value: true, reason: "Token Info reports is_honeypot = true — sell-block detected." };
  }
  if (mega === false) {
    return { gate: "G1", name: "Honeypot", pass: false, value: hp, reason: "Megafilter checks=no_honeypot excluded this pool server-side." };
  }
  if (hp !== false && mega !== true) {
    return { gate: "G1", name: "Honeypot", pass: false, value: hp, reason: "UNVERIFIED: is_honeypot not reported false and no Megafilter no_honeypot check ran — unknown never passes." };
  }
  const via = mega === true ? "Megafilter no_honeypot check passed" : "Token Info is_honeypot = false (no Megafilter run)";
  return {
    gate: "G1", name: "Honeypot", pass: true, value: hp,
    reason: `Not a honeypot: ${via}.`,
  };
}

export function gateG2MintAuthority(ctx: GateContext): GateResult {
  const t = ctx.token;
  if (!t || !t.mintAuthorityKnown) {
    return { gate: "G2", name: "Mint authority revoked", pass: false, value: null, reason: "Mint authority not reported by the data source — revocation cannot be verified, so the gate does not pass." };
  }
  return t.mintAuthority === null
    ? { gate: "G2", name: "Mint authority revoked", pass: true, value: null, reason: "mint_authority = null (revoked) in Token Info." }
    : { gate: "G2", name: "Mint authority revoked", pass: false, value: t.mintAuthority, reason: `mint_authority is still set (${t.mintAuthority}) — supply can be inflated.` };
}

export function gateG3FreezeAuthority(ctx: GateContext): GateResult {
  const t = ctx.token;
  if (!t || !t.freezeAuthorityKnown) {
    return { gate: "G3", name: "Freeze authority revoked", pass: false, value: null, reason: "Freeze authority not reported by the data source — revocation cannot be verified, so the gate does not pass." };
  }
  return t.freezeAuthority === null
    ? { gate: "G3", name: "Freeze authority revoked", pass: true, value: null, reason: "freeze_authority = null (revoked) in Token Info." }
    : { gate: "G3", name: "Freeze authority revoked", pass: false, value: t.freezeAuthority, reason: `freeze_authority is still set (${t.freezeAuthority}) — holders can be frozen (honeypot mechanism).` };
}

export function gateG4GtScore(ctx: GateContext): GateResult {
  const score = ctx.token?.gtScore ?? null;
  const floor = ctx.config.gtScoreFloor;
  if (ctx.megafilter.goodGtScore !== null) {
    return {
      gate: "G4", name: "GT Score floor", pass: ctx.megafilter.goodGtScore, value: score,
      reason: `Megafilter checks=good_gt_score ${ctx.megafilter.goodGtScore ? "passed" : "failed"} server-side; recorded gt_score = ${score ?? "unknown"}.`,
    };
  }
  if (score === null) {
    return { gate: "G4", name: "GT Score floor", pass: false, value: null, reason: "gt_score not reported — the floor cannot be verified, so the gate does not pass." };
  }
  return {
    gate: "G4", name: "GT Score floor", pass: score >= floor, value: score,
    reason: `gt_score = ${score} vs floor ${floor}.`,
  };
}

export function gateG5Liquidity(ctx: GateContext): GateResult {
  const r = ctx.pool.reserveInUsd;
  const floor = ctx.config.liquidityFloorUsd;
  if (r === null) {
    return { gate: "G5", name: "Liquidity floor", pass: false, value: null, reason: "reserve_in_usd not reported — the floor cannot be verified." };
  }
  return {
    gate: "G5", name: "Liquidity floor", pass: r >= floor, value: r,
    reason: `reserve = ${usd(r)} vs floor ${usd(floor)} (${ctx.config.preset} preset).`,
  };
}

export function gateG6LpLocked(ctx: GateContext): GateResult {
  const locked = ctx.pool.lockedLiquidityPercentage;
  if (locked !== null) {
    return {
      gate: "G6", name: "LP immobilised", pass: locked >= 50, value: locked,
      reason: `locked_liquidity_percentage = ${pct(locked)} (CoinGecko Pool Data) vs required >= 50%.`,
    };
  }
  const rc = ctx.rugcheck?.lpLockedPct ?? null;
  if (rc !== null) {
    return {
      gate: "G6", name: "LP immobilised", pass: rc >= 50, value: rc,
      reason: `CoinGecko locked_liquidity_percentage not populated for this pool; RugCheck cross-check lpLockedPct = ${pct(rc)} vs required >= 50%.`,
    };
  }
  return {
    gate: "G6", name: "LP immobilised", pass: false, value: null,
    reason: "UNKNOWN: locked-liquidity share missing (CoinGecko field null, RugCheck cross-check unavailable) — shown as UNKNOWN, never as 0%, and never silently passed.",
  };
}

export function gateG7Concentration(ctx: GateContext): GateResult {
  const top10 = ctx.token?.top10SharePct ?? null;
  if (top10 !== null) {
    return {
      gate: "G7", name: "Concentration ceiling", pass: top10 <= 50, value: top10,
      reason: `Top-10 holders hold ${pct(top10)} of supply (Token Info holders.distribution_percentage.top_10) vs ceiling 50%.`,
    };
  }
  const rc = ctx.rugcheck?.top10SharePct ?? null;
  if (rc !== null) {
    return {
      gate: "G7", name: "Concentration ceiling", pass: rc <= 50, value: rc,
      reason: `Token Info holder distribution not populated; RugCheck cross-check top-10 share = ${pct(rc)} vs ceiling 50%.`,
    };
  }
  return {
    gate: "G7", name: "Concentration ceiling", pass: false, value: null,
    reason: "Holder distribution unknown (Token Info holders data not populated, RugCheck cross-check unavailable) — demoted per spec, never silently passed.",
  };
}

export function gateG8Activity(ctx: GateContext): GateResult {
  const h1 = ctx.pool.transactions.h1;
  if (!h1 || h1.buys === null || h1.buyers === null) {
    return { gate: "G8", name: "Activity floor", pass: false, value: null, reason: "First-hour transaction window not reported — the activity floor cannot be verified." };
  }
  const pass = h1.buys >= 30 && h1.buyers >= 15;
  return {
    gate: "G8", name: "Activity floor", pass, value: h1.buys,
    reason: `First-hour window: ${h1.buys} buys (floor 30) and ${h1.buyers} unique buyers (floor 15).`,
  };
}

export function gateG9Age(ctx: GateContext): GateResult {
  const created = ctx.pool.poolCreatedAt ? Date.parse(ctx.pool.poolCreatedAt) : NaN;
  if (!Number.isFinite(created)) {
    return { gate: "G9", name: "Age window", pass: false, value: null, reason: "pool_created_at not reported — the age window cannot be verified." };
  }
  const ageMin = (ctx.now.getTime() - created) / 60_000;
  const pass = ageMin >= 5 && ageMin <= 360;
  return {
    gate: "G9", name: "Age window", pass, value: Math.round(ageMin * 10) / 10,
    reason: `Pool age at first screen = ${ageMin.toFixed(1)} minutes; window is 5 minutes to 6 hours.`,
  };
}

export function gateG10CreatorHistory(ctx: GateContext): GateResult {
  const rc = ctx.rugcheck;
  if (!rc) {
    return { gate: "G10", name: "Creator rug history", pass: false, value: null, reason: "Finalist gate not verified — RugCheck report unavailable for this token." };
  }
  const rugRisk = rc.risks.find((r) => /creator/i.test(r.name + " " + r.description) && /rugg/i.test(r.name + " " + r.description));
  if (rugRisk) {
    return { gate: "G10", name: "Creator rug history", pass: false, value: rugRisk.name, reason: `RugCheck flags creator history: "${rugRisk.name}" — ${rugRisk.description}` };
  }
  const ruggedPrior = rc.creatorTokens.find((t) => t.rugged === true && t.mint !== ctx.token?.tokenAddress);
  if (ruggedPrior) {
    return { gate: "G10", name: "Creator rug history", pass: false, value: ruggedPrior.mint, reason: `Creator previously launched a token RugCheck marks rugged: ${ruggedPrior.mint}.` };
  }
  return {
    gate: "G10", name: "Creator rug history", pass: true, value: rc.creatorTokens.length,
    reason: `RugCheck reports ${rc.creatorTokens.length} prior creator token(s), none flagged rugged.`,
  };
}

/** Run all 10 gates in order. G10 is the finalist gate (RugCheck enrichment). */
export function runAllGates(ctx: GateContext): GateResult[] {
  return [
    gateG1Honeypot(ctx),
    gateG2MintAuthority(ctx),
    gateG3FreezeAuthority(ctx),
    gateG4GtScore(ctx),
    gateG5Liquidity(ctx),
    gateG6LpLocked(ctx),
    gateG7Concentration(ctx),
    gateG8Activity(ctx),
    gateG9Age(ctx),
    gateG10CreatorHistory(ctx),
  ];
}
