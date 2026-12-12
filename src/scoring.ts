/**
 * The published scoring formula — ILMU.md §3.2. Computed ONLY for pools that
 * pass all 10 hard gates; the score ranks survivors, it never rescues a
 * gate failure. Every component shows its inputs so any score can be
 * re-derived by hand from the same payloads.
 *
 * Two evidence-driven rules from the study are baked in:
 *  - creation-block DISTINCT-BUYER COUNT is a score modifier (strong,
 *    monotone evidence — ILMU.md S8);
 *  - bundled share is a published VARIANCE WARNING with a penalty only —
 *    never a silent kill (the evidence conflicts: it predicts variance,
 *    not direction — ILMU.md S9).
 */
import type { EarlyBuyerStats, PoolSnapshot, ScoreBreakdown, ScoreComponent, TokenInfo } from "./types.js";

export interface ScoringContext {
  pool: PoolSnapshot;
  token: TokenInfo | null;
  /** Best available locked-LP percentage (CoinGecko field, else RugCheck cross-check, else null). */
  resolvedLockedPct: number | null;
  /** Best available top-10 holder share % (Token Info, else RugCheck cross-check, else null). */
  resolvedTop10Pct: number | null;
  earlyBuyers: EarlyBuyerStats | null;
  /** Whether the pool also appears in the network trending list at screen time. */
  trending: boolean;
  /** Holder-count growth % since screen — only known at re-grade time; null at screen. */
  holderGrowthPct: number | null;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const r1 = (n: number) => {
  const v = Math.round(n * 10) / 10;
  return v === 0 ? 0 : v; // normalise -0
};

export function computeScore(ctx: ScoringContext): ScoreBreakdown {
  const components: ScoreComponent[] = [];
  const warnings: string[] = [];
  const { pool, token } = ctx;

  // 1. Liquidity depth 0-20 — log-scaled, $10k -> 0, saturates ~$250k.
  {
    const r = pool.reserveInUsd;
    const pts = r === null ? 0 : 20 * clamp01((Math.log10(Math.max(r, 1)) - 4) / (Math.log10(250_000) - 4));
    components.push({
      component: "Liquidity depth", points: r1(pts), maxPoints: 20,
      detail: r === null ? "reserve_in_usd not reported — scored 0." : `reserve $${Math.round(r).toLocaleString("en-US")}, log-scaled $10k..$250k.`,
    });
  }

  // 2. LP immobilisation quality 0-15 — 100% locked/burned = full marks.
  {
    const locked = ctx.resolvedLockedPct;
    const pts = locked === null ? 0 : 15 * clamp01(locked / 100);
    components.push({
      component: "LP immobilisation quality", points: r1(pts), maxPoints: 15,
      detail: locked === null ? "Locked share unknown — scored 0." : `${locked.toFixed(1)}% of LP locked/burned.`,
    });
  }

  // 3. Distribution health 0-15 — inverse of top-10 share; holder-count growth adjusts at re-grade.
  {
    const top10 = ctx.resolvedTop10Pct;
    let pts = top10 === null ? 0 : 15 * clamp01(1 - top10 / 100);
    let detail = top10 === null ? "Holder distribution unknown — scored 0." : `Top-10 holders hold ${top10.toFixed(1)}% of supply.`;
    if (ctx.holderGrowthPct !== null) {
      const adj = Math.max(-50, Math.min(20, ctx.holderGrowthPct)) * 0.1;
      pts = Math.min(15, Math.max(0, pts + adj));
      detail += ` Holder count growth ${ctx.holderGrowthPct.toFixed(1)}% since screen (adjustment ${adj >= 0 ? "+" : ""}${adj.toFixed(1)}).`;
    }
    components.push({ component: "Distribution health", points: r1(pts), maxPoints: 15, detail });
  }

  // 4. Real-demand quality 0-20 — unique buyers, wash discount, net buy share.
  {
    const w = pool.transactions.h1 ?? pool.transactions.h6 ?? pool.transactions.h24;
    if (!w || w.buys === null || w.sells === null || w.buyers === null || w.sellers === null) {
      components.push({ component: "Real-demand quality", points: 0, maxPoints: 20, detail: "Transaction windows not reported — scored 0." });
    } else {
      const totalTx = w.buys + w.sells;
      const uniqueTotal = Math.max(1, w.buyers + w.sellers);
      const tradesPerUnique = totalTx / uniqueTotal;
      const buyShare = totalTx > 0 ? w.buys / totalTx : 0;
      const ubScore = Math.min(1, w.buyers / 100);
      const netScore = clamp01((buyShare - 0.5) * 2);
      const washDiscount = Math.min(1, 4 / Math.max(1, tradesPerUnique));
      const pts = 20 * (0.5 * ubScore + 0.5 * netScore) * washDiscount;
      components.push({
        component: "Real-demand quality", points: r1(pts), maxPoints: 20,
        detail: `${w.buyers} unique buyers; buy share ${(buyShare * 100).toFixed(0)}% of txs (tx-count proxy until the G5 stream supplies buy/sell volume); ${tradesPerUnique.toFixed(1)} trades per unique wallet (wash discount x${washDiscount.toFixed(2)}).`,
      });
    }
  }

  // 5. Momentum 0-15 — price change windows + trending cross-check.
  {
    const h1 = pool.priceChangePct.h1 ?? 0;
    const m5 = pool.priceChangePct.m5 ?? 0;
    const pts = 15 * (0.6 * clamp01((h1 ?? 0) / 100) + 0.25 * clamp01((m5 ?? 0) / 30) + 0.15 * (ctx.trending ? 1 : 0));
    components.push({
      component: "Momentum", points: r1(pts), maxPoints: 15,
      detail: `Price change 5m ${m5 ?? "n/a"}%, 1h ${h1 ?? "n/a"}%; ${ctx.trending ? "also on the trending list." : "not on the trending list."}`,
    });
  }

  // 6. Info / social completeness 0-5.
  {
    const info = token?.gtScoreDetails?.info ?? null;
    let pts = info === null ? 0 : 3 * clamp01(info / 100);
    const bits: string[] = [`GT info sub-score ${info ?? "unknown"}`];
    if (token && token.websites.length > 0) { pts += 1; bits.push("website present"); }
    if (token?.twitterHandle) { pts += 0.5; bits.push("X present"); }
    if (token?.telegramHandle) { pts += 0.5; bits.push("Telegram present"); }
    components.push({ component: "Info / social completeness", points: r1(Math.min(5, pts)), maxPoints: 5, detail: bits.join("; ") + "." });
  }

  // 7. Bundle variance modifier -10..0 — penalty only, published as a variance warning, never a silent kill.
  {
    const s = ctx.earlyBuyers?.top3EarlyBuyShare ?? null;
    let pts = 0;
    let detail = "Early-buyer concentration not computed (no trade data).";
    if (s !== null) {
      pts = s > 0.2 ? -10 * clamp01((s - 0.2) / 0.8) : 0;
      detail = `Top-3 first-minute buyers account for ${(s * 100).toFixed(0)}% of early buy volume.`;
      if (s > 0.2) {
        warnings.push(`High early-buyer concentration (${(s * 100).toFixed(0)}% of early volume in 3 wallets) = high variance: pumps harder, dumps harder. This is a variance warning, not a rug verdict.`);
      }
    }
    components.push({ component: "Bundle variance modifier", points: r1(pts), maxPoints: 0, detail });
  }

  // 8. First-block load modifier -10..0 — distinct creation-block buyers (ILMU.md S8).
  {
    const n = ctx.earlyBuyers?.distinctEarlyBuyers ?? null;
    let pts = 0;
    let detail = "Creation-block buyer count not computed (no trade data).";
    if (n !== null) {
      pts = -10 * clamp01((n - 5) / 15);
      detail = `${n} distinct buyer wallets in the creation block / first minute.`;
      if (n >= 20) {
        warnings.push(`${n} distinct wallets bought in the creation block — in a 493k-token study this cohort rugged at 74.6% within 24h. Scored as a strong penalty, published here, not hidden.`);
      }
    }
    components.push({ component: "First-block load modifier", points: r1(pts), maxPoints: 0, detail });
  }

  const total = Math.round(Math.min(100, Math.max(0, components.reduce((s, c) => s + c.points, 0))));
  return { total, components, warnings };
}
