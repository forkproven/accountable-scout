import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { formatTelegramAlert, formatTelegramVerdict } from "../src/format.js";
import { buildEvaluationRecord, buildRecheckRecord, evaluatePool } from "../src/screen.js";
import type { PoolSnapshot, TokenInfo, Trade } from "../src/types.js";
import type { RugCheckReport } from "../src/rugcheck.js";

const config = loadConfig({});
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

function survivorEvaluation() {
  return evaluatePool(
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
}

describe("telegram config", () => {
  it("reads bot token and chat id from env, null when unset", () => {
    const bare = loadConfig({});
    assert.equal(bare.telegramBotToken, null);
    assert.equal(bare.telegramChatId, null);
    const set = loadConfig({ TELEGRAM_BOT_TOKEN: "t0ken", TELEGRAM_CHAT_ID: "-100123" });
    assert.equal(set.telegramBotToken, "t0ken");
    assert.equal(set.telegramChatId, "-100123");
  });
});

describe("formatTelegramAlert", () => {
  it("renders the alert anatomy: verdict, score, gates, addresses, attribution", () => {
    const ev = survivorEvaluation();
    assert.equal(ev.decision, "alert");
    const text = formatTelegramAlert(ev);
    assert.match(text, /SCOUT ALERT/);
    assert.match(text, /Score \d+\/100/);
    assert.match(text, /all 10 gates passed/);
    assert.match(text, /Pool: PoolSynthetic111/);
    assert.match(text, /Token: MintSynthetic111/);
    assert.match(text, /geckoterminal\.com\/solana\/pools\/PoolSynthetic111/);
    assert.match(text, /Data by CoinGecko API/);
    assert.ok(text.length <= 4096, `alert within Telegram limit (${text.length} chars)`);
  });
});

describe("formatTelegramVerdict", () => {
  it("+1h posts are snapshots without a grade", () => {
    const ev = survivorEvaluation();
    const record = buildEvaluationRecord(ev, config);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.55, reserveInUsd: 210_000 };
    const rec = buildRecheckRecord(record, "+1h", fresh, new Date("2026-12-01T01:30:00Z"));
    const text = formatTelegramVerdict(record, rec);
    assert.match(text, /\+1H CHECK/);
    assert.doesNotMatch(text, /VERDICT/);
  });

  it("+24h HIT verdict carries the grade and the baseline comparison", () => {
    const ev = survivorEvaluation();
    const record = buildEvaluationRecord(ev, config);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.6, reserveInUsd: 190_000 };
    const rec = buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z"));
    assert.equal(rec.grade, "HIT");
    const text = formatTelegramVerdict(record, rec);
    assert.match(text, /\+24H VERDICT/);
    assert.match(text, /HIT/);
    assert.match(text, /Data by CoinGecko API/);
  });

  it("+24h MISS verdict is rendered with the same prominence as HIT", () => {
    const ev = survivorEvaluation();
    const record = buildEvaluationRecord(ev, config);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.02, reserveInUsd: 5_000 };
    const rec = buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z"));
    assert.equal(rec.grade, "MISS");
    const text = formatTelegramVerdict(record, rec);
    assert.match(text, /MISS/);
  });

  it("a sampled rejection that rugs renders as RUG CAUGHT", () => {
    const badToken: TokenInfo = { ...token, top10SharePct: 95 };
    const ev = evaluatePool(
      { pool, token: badToken, trades, rugcheck, now: new Date("2026-12-01T00:30:00Z") },
      config,
    );
    assert.equal(ev.decision, "reject");
    const record = { ...buildEvaluationRecord(ev, config), rejectSampled: true };
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.01, reserveInUsd: 800 };
    const rec = buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z"));
    assert.equal(rec.grade, "RUG-CAUGHT");
    const text = formatTelegramVerdict(record, rec);
    assert.match(text, /RUG CAUGHT/);
    assert.match(text, /gate\(s\): G7/);
  });
});
