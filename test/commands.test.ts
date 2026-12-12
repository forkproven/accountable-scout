import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type ScoutConfig } from "../src/config.js";
import { Ledger } from "../src/ledger.js";
import { BotCommandService, parseBotCommand, type ScreenPoolFn } from "../src/commands.js";
import { TelegramClient, type TelegramUpdate } from "../src/telegram.js";
import { buildEvaluationRecord, buildRecheckRecord, evaluatePool } from "../src/screen.js";
import type { PoolSnapshot, TokenInfo, Trade } from "../src/types.js";
import type { RugCheckReport } from "../src/rugcheck.js";

const CREATED = "2026-12-01T00:00:00Z";
const NOW = new Date("2026-12-01T00:30:00Z");

const pool: PoolSnapshot = {
  poolAddress: "9xQeVvSMc2kZDkCqQWcA7sM3nB8pR5tY6uJ4hG2fD1sW",
  name: "SYN / SOL",
  baseTokenAddress: "7nYMFQ4kZQwErTyUi9pAsDfGhJkLzXcVbNm12345678",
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
  tokenAddress: "7nYMFQ4kZQwErTyUi9pAsDfGhJkLzXcVbNm12345678",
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
  mint: "7nYMFQ4kZQwErTyUi9pAsDfGhJkLzXcVbNm12345678",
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

/** A service over a temp ledger; the fetcher runs the real pipeline on fixtures, no network. */
function freshService(tokenOverride?: TokenInfo): { service: BotCommandService; ledger: Ledger; config: ScoutConfig } {
  const dir = mkdtempSync(join(tmpdir(), "scout-cmd-"));
  const config = loadConfig({ SCOUT_LEDGER_PATH: join(dir, "ledger.jsonl") });
  const ledger = new Ledger(config.ledgerPath);
  const screenPool: ScreenPoolFn = async (poolAddress: string) => {
    if (poolAddress !== pool.poolAddress) {
      throw new Error(`GET /onchain/networks/solana/pools/${poolAddress} failed with HTTP 404`);
    }
    return evaluatePool(
      { pool, token: tokenOverride ?? token, trades, rugcheck, trendingPoolAddresses: new Set([pool.poolAddress]), now: NOW },
      config,
    );
  };
  return { service: new BotCommandService({ config, ledger, screenPool }), ledger, config };
}

describe("parseBotCommand", () => {
  it("parses commands, group @bot suffixes, and rejects non-commands", () => {
    assert.deepEqual(parseBotCommand("/screen PoolX"), { command: "screen", arg: "PoolX" });
    assert.deepEqual(parseBotCommand("/why@AccountableScoutBot abc-123"), { command: "why", arg: "abc-123" });
    assert.deepEqual(parseBotCommand("/WHY"), { command: "why", arg: "" });
    assert.equal(parseBotCommand("just a message"), null);
    assert.equal(parseBotCommand(""), null);
  });
});

describe("handleText routing", () => {
  it("/help returns usage; unknown commands and plain text are not handled", async () => {
    const { service } = freshService();
    const help = await service.handleText("/help");
    assert.match(help!, /\/screen/);
    assert.match(help!, /\/why/);
    assert.equal(await service.handleText("/frobnicate now"), null);
    assert.equal(await service.handleText("gm everyone"), null);
  });
});

describe("/screen", () => {
  it("screens by pool address, replies with the per-gate verdict, and records it", async () => {
    const { service, ledger } = freshService();
    const reply = await service.handleText(`/screen ${pool.poolAddress}`);
    assert.ok(reply);
    assert.match(reply, /SCREEN — SYN \/ SOL: WOULD ALERT/);
    assert.match(reply, /✅ G1 Honeypot/);
    assert.match(reply, /✅ G10 Creator rug history/);
    assert.match(reply, /score Liquidity depth:/);
    assert.ok(reply.length <= 4096, `reply within Telegram limit (${reply.length} chars)`);
    assert.equal(ledger.evaluations().length, 1);
    assert.equal(ledger.evaluations()[0].evaluation.decision, "alert");
  });

  it("resolves a token mint and a symbol from the ledger, noting the previous screen", async () => {
    const { service, ledger } = freshService();
    await service.handleText(`/screen ${pool.poolAddress}`);
    const byMint = await service.handleText(`/screen ${pool.baseTokenAddress}`);
    assert.match(byMint!, /WOULD ALERT/);
    assert.match(byMint!, /Previously screened at/);
    const bySymbol = await service.handleText("/screen syn");
    assert.match(bySymbol!, /WOULD ALERT/);
    assert.equal(ledger.evaluations().length, 3);
  });

  it("a rejected pool shows the failed gates in full", async () => {
    const badToken: TokenInfo = { ...token, top10SharePct: 95 };
    const { service } = freshService(badToken);
    const reply = await service.handleText(`/screen ${pool.poolAddress}`);
    assert.match(reply!, /REJECTED — failed gate\(s\): G7/);
    assert.match(reply!, /❌ G7 Concentration ceiling/);
  });

  it("unresolvable names and unknown addresses get an honest error, not a verdict", async () => {
    const { service, ledger } = freshService();
    const byName = await service.handleText("/screen nosuchtoken");
    assert.match(byName!, /Could not resolve/);
    const unknown = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    const byAddr = await service.handleText(`/screen ${unknown}`);
    assert.match(byAddr!, /Could not screen/);
    assert.match(byAddr!, /HTTP 404/);
    assert.equal(ledger.evaluations().length, 0);
  });

  it("no argument returns usage", async () => {
    const { service } = freshService();
    assert.match((await service.handleText("/screen"))!, /Usage: \/screen/);
  });
});

describe("/why", () => {
  it("on an empty ledger there is nothing to explain", async () => {
    const { service } = freshService();
    assert.match((await service.handleText("/why"))!, /ledger is empty/);
  });

  it("explains the latest alert: gates, score decomposition, pending grading", async () => {
    const { service } = freshService();
    await service.handleText(`/screen ${pool.poolAddress}`);
    const reply = await service.handleText("/why");
    assert.ok(reply);
    assert.match(reply, /🧭 WHY — SYN \/ SOL/);
    assert.match(reply, /Decision: ALERTED/);
    assert.match(reply, /Score decomposition \(total \d+\/100\)/);
    assert.match(reply, /Grading status:/);
    assert.match(reply, /\+1h: pending — due/);
    assert.match(reply, /\+24h: pending — due/);
    assert.ok(reply.length <= 4096, `reply within Telegram limit (${reply.length} chars)`);
  });

  it("resolves by id prefix and reports a landed +24h grade", async () => {
    const { service, ledger } = freshService();
    await service.handleText(`/screen ${pool.poolAddress}`);
    const record = ledger.evaluations()[0];
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.6, reserveInUsd: 190_000 };
    ledger.appendRecheck(buildRecheckRecord(record, "+24h", fresh, new Date("2026-12-02T00:30:00Z")));
    const reply = await service.handleText(`/why ${record.evaluation.id.slice(0, 8)}`);
    assert.match(reply!, /\+24h: checked at/);
    assert.match(reply!, /grade HIT/);
  });

  it("with no alerts yet, falls back to the latest screen and says so", async () => {
    const badToken: TokenInfo = { ...token, top10SharePct: 95 };
    const { service } = freshService(badToken);
    await service.handleText(`/screen ${pool.poolAddress}`);
    const reply = await service.handleText("/why");
    assert.match(reply!, /^No alerts yet/);
    assert.match(reply!, /Decision: REJECTED/);
    assert.match(reply!, /Score: none/);
  });

  it("a sampled rejection that rugs explains as RUG-CAUGHT", async () => {
    const { service, ledger, config } = freshService();
    const ev = evaluatePool(
      { pool, token: { ...token, top10SharePct: 95 }, trades, rugcheck, now: NOW },
      config,
    );
    assert.equal(ev.decision, "reject");
    // Force the sampled-cohort shape (deterministic sampling is hash-based;
    // the handler must explain whichever shape the ledger holds).
    const sampled = {
      ...buildEvaluationRecord(ev, config),
      rejectSampled: true,
      rechecks: [{ horizon: "+24h" as const, dueAt: "2026-12-02T00:30:00.000Z", done: false }],
    };
    ledger.appendEvaluation(sampled);
    const fresh: PoolSnapshot = { ...pool, priceUsd: 0.01, reserveInUsd: 800 };
    ledger.appendRecheck(buildRecheckRecord(sampled, "+24h", fresh, new Date("2026-12-02T00:30:00Z")));
    const reply = await service.handleText(`/why ${pool.poolAddress}`);
    assert.match(reply!, /grade RUG-CAUGHT/);
  });

  it("an unmatched argument is an honest miss", async () => {
    const { service } = freshService();
    await service.handleText(`/screen ${pool.poolAddress}`);
    assert.match((await service.handleText("/why zzzz-no-match"))!, /No ledger evaluation matches/);
  });
});

describe("handleUpdates (dry-run)", () => {
  it("collects replies per chat and the next offset, sending nothing itself", async () => {
    const { service } = freshService();
    const updates: TelegramUpdate[] = [
      { updateId: 41, message: { messageId: 1, chatId: "111", text: "/help", fromUsername: "a" } },
      { updateId: 42, message: { messageId: 2, chatId: "111", text: "not a command", fromUsername: "a" } },
      { updateId: 43, message: null },
      { updateId: 44, message: { messageId: 3, chatId: "-100999", text: `/screen ${pool.poolAddress}`, fromUsername: "b" } },
    ];
    const sent: { chatId: string; text: string }[] = [];
    const { replies, nextOffset } = await service.handleUpdates(updates, async (chatId, text) => {
      sent.push({ chatId, text });
    });
    assert.equal(replies.length, 2);
    assert.equal(replies[0].chatId, "111");
    assert.equal(replies[1].chatId, "-100999");
    assert.equal(nextOffset, 45);
    assert.deepEqual(sent, replies);
  });
});

describe("TelegramClient.getUpdates", () => {
  it("normalises Bot API updates and posts to the getUpdates method", async () => {
    const config = loadConfig({ TELEGRAM_BOT_TOKEN: "t0ken", TELEGRAM_CHAT_ID: "-100123" });
    const client = new TelegramClient(config);
    const original = globalThis.fetch;
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      seenUrl = String(url);
      seenBody = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          ok: true,
          result: [
            {
              update_id: 5,
              message: { message_id: 9, chat: { id: -100123 }, text: "/why", from: { username: "bob" } },
            },
            { update_id: 6, edited_message: { message_id: 10 } },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      const updates = await client.getUpdates(5);
      assert.match(seenUrl, /\/getUpdates$/);
      assert.equal(seenBody.offset, 5);
      assert.deepEqual(seenBody.allowed_updates, ["message"]);
      assert.equal(updates.length, 2);
      assert.deepEqual(updates[0], {
        updateId: 5,
        message: { messageId: 9, chatId: "-100123", text: "/why", fromUsername: "bob" },
      });
      assert.equal(updates[1].message, null);
    } finally {
      globalThis.fetch = original;
    }
  });
});
