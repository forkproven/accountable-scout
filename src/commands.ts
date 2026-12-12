/**
 * Bot command handlers — the interactive surface of the Scout.
 *
 *   /screen <pool address | token mint | token name>
 *       Runs the production gate pipeline on one pool, right now, and
 *       replies with the full per-gate verdict. The evaluation is
 *       appended to the public ledger, exactly like a loop evaluation —
 *       an on-demand screen is part of the track record, not a private
 *       answer.
 *   /why [evaluation id | pool | token | name]
 *       Explains one ledger evaluation: the gate verdicts, the score
 *       decomposition, and where its +1h/+24h grading stands. With no
 *       argument it explains the latest ALERT — or, while no alert
 *       exists, the latest screen, and says so plainly.
 *
 * Dry-run discipline: the handlers depend on an injected ScreenPoolFn
 * and the Ledger only — never on a Telegram token. They can be driven
 * from tests, from a file of exported updates (scripts/bot-commands.ts),
 * or from live getUpdates polling, unchanged. Sending is the caller's
 * decision, passed in as an optional send function.
 */
import type { ScoutConfig } from "./config.js";
import { CoinGeckoClient, hashPayload } from "./client.js";
import { RugCheckClient } from "./rugcheck.js";
import { Ledger } from "./ledger.js";
import { buildEvaluationRecord, evaluatePool } from "./screen.js";
import { formatTelegramScreen, formatTelegramWhy } from "./format.js";
import type { TelegramUpdate } from "./telegram.js";
import type { Evaluation, EvaluationRecord } from "./types.js";

/** Fetch + evaluate one pool. Injected so tests run with zero network. */
export type ScreenPoolFn = (poolAddress: string) => Promise<Evaluation>;

export interface BotCommandContext {
  config: ScoutConfig;
  ledger: Ledger;
  screenPool: ScreenPoolFn;
}

/**
 * The production screen fetcher — the same fetch sequence as the CLI
 * (src/index.ts): pool, token info, trades, trending set, RugCheck for
 * the base token, then the gate pipeline.
 */
export function createLiveScreenPool(config: ScoutConfig): ScreenPoolFn {
  const cg = new CoinGeckoClient(config);
  const rc = new RugCheckClient();
  return async (poolAddress: string) => {
    const { pool, raw: poolRaw } = await cg.getPool(poolAddress);
    const tokenAddr = pool.baseTokenAddress;
    const [tokenRes, tradesRes, trendingRes] = await Promise.all([
      tokenAddr ? cg.getTokenInfo(tokenAddr) : Promise.resolve(null),
      cg.getPoolTrades(poolAddress),
      cg.getTrendingPools().catch(() => null),
    ]);
    const rugcheck = tokenAddr ? await rc.getReport(tokenAddr) : null;
    return evaluatePool(
      {
        pool,
        token: tokenRes?.token ?? null,
        trades: tradesRes.trades,
        rugcheck,
        trendingPoolAddresses: new Set((trendingRes?.pools ?? []).map((p) => p.poolAddress)),
        sourceHashes: {
          pool: hashPayload(poolRaw),
          ...(tokenRes ? { tokenInfo: hashPayload(tokenRes.raw) } : {}),
          trades: hashPayload(tradesRes.raw),
        },
      },
      config,
    );
  };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const COMMAND_USAGE = [
  "🛰 Accountable Scout commands:",
  "/screen <pool address, token mint, or token name> — run the 10 gates on one pool now and show the full per-gate verdict.",
  "/why [evaluation id] — explain an evaluation from the public ledger: gates, score decomposition, +1h/+24h grading status. No id = the latest alert (or the latest screen, while there are no alerts).",
  "Every verdict follows the gates and grading definitions published in GRADING.md. Data by CoinGecko API",
].join("\n");

export function parseBotCommand(text: string): { command: string; arg: string } | null {
  const m = text.trim().match(/^\/([a-zA-Z]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+))?$/);
  if (!m) return null;
  return { command: m[1].toLowerCase(), arg: (m[2] ?? "").trim() };
}

type Resolution<T> = { ok: true; value: T } | { ok: false; reply: string };

export class BotCommandService {
  constructor(private ctx: BotCommandContext) {}

  /** Handle one raw message text. Returns the reply, or null when the text is not a known command. */
  async handleText(text: string): Promise<string | null> {
    const parsed = parseBotCommand(text);
    if (!parsed) return null;
    switch (parsed.command) {
      case "start":
      case "help":
        return COMMAND_USAGE;
      case "screen":
        return this.screen(parsed.arg);
      case "why":
        return this.why(parsed.arg);
      default:
        return null;
    }
  }

  /**
   * Handle one Telegram update. When `send` is given the reply is sent
   * through it; either way the reply (if any) is returned, so dry-run
   * callers can collect replies without a token.
   */
  async handleUpdate(
    update: TelegramUpdate,
    send?: (chatId: string, text: string) => Promise<void>,
  ): Promise<{ chatId: string; text: string } | null> {
    const msg = update.message;
    if (!msg || msg.text === null) return null;
    const reply = await this.handleText(msg.text);
    if (reply === null) return null;
    if (send) await send(msg.chatId, reply);
    return { chatId: msg.chatId, text: reply };
  }

  /** Handle a batch of updates; returns the replies and the next getUpdates offset. */
  async handleUpdates(
    updates: TelegramUpdate[],
    send?: (chatId: string, text: string) => Promise<void>,
  ): Promise<{ replies: { chatId: string; text: string }[]; nextOffset: number | undefined }> {
    const replies: { chatId: string; text: string }[] = [];
    let maxId: number | undefined;
    for (const u of updates) {
      if (maxId === undefined || u.updateId > maxId) maxId = u.updateId;
      const r = await this.handleUpdate(u, send);
      if (r) replies.push(r);
    }
    return { replies, nextOffset: maxId === undefined ? undefined : maxId + 1 };
  }

  // --- /screen ---

  private resolveScreenTarget(arg: string): Resolution<string> {
    const evals = this.ctx.ledger.evaluations();
    const pools = new Set(evals.map((r) => r.evaluation.pool.poolAddress));
    if (pools.has(arg)) return { ok: true, value: arg };
    const byToken = evals.find((r) => r.evaluation.pool.baseTokenAddress === arg);
    if (byToken) return { ok: true, value: byToken.evaluation.pool.poolAddress };
    const needle = arg.toLowerCase();
    const byName = new Set(
      evals
        .filter(
          (r) =>
            r.evaluation.pool.name?.toLowerCase() === needle ||
            r.evaluation.pool.name?.toLowerCase().startsWith(needle) ||
            r.evaluation.token?.symbol?.toLowerCase() === needle,
        )
        .map((r) => r.evaluation.pool.poolAddress),
    );
    if (byName.size === 1) return { ok: true, value: [...byName][0] };
    if (byName.size > 1) {
      return {
        ok: false,
        reply: `"${arg}" matches ${byName.size} pools in the ledger — screen one by its pool address instead:\n${[...byName].join("\n")}`,
      };
    }
    if (BASE58.test(arg)) return { ok: true, value: arg };
    return {
      ok: false,
      reply:
        `Could not resolve "${arg}" to a pool. /screen takes a Solana pool address, ` +
        `a token mint the Scout has screened before, or the name of a pool in the ledger.`,
    };
  }

  private async screen(arg: string): Promise<string> {
    if (!arg) {
      return "Usage: /screen <pool address, token mint, or token name> — runs the 10 gates on one pool and shows the full verdict.";
    }
    const target = this.resolveScreenTarget(arg);
    if (!target.ok) return target.reply;
    const poolAddress = target.value;
    const previous = [...this.ctx.ledger.evaluations()]
      .filter((r) => r.evaluation.pool.poolAddress === poolAddress)
      .sort((a, b) => (a.evaluation.evaluatedAt < b.evaluation.evaluatedAt ? 1 : -1))[0];
    let ev: Evaluation;
    try {
      ev = await this.ctx.screenPool(poolAddress);
    } catch (err) {
      return (
        `Could not screen ${poolAddress}: ${String(err).slice(0, 200)}\n` +
        `If that was a token mint, /screen needs the pool address (a mint alone does not identify a pool).`
      );
    }
    this.ctx.ledger.appendEvaluation(buildEvaluationRecord(ev, this.ctx.config));
    let text = formatTelegramScreen(ev);
    if (previous) {
      const prev = previous.evaluation;
      text +=
        `\nPreviously screened at ${prev.evaluatedAt}: ${prev.decision === "alert" ? `ALERT, score ${prev.score?.total ?? "?"}/100` : "REJECTED"}` +
        ` (ledger evaluation ${prev.id.slice(0, 8)}…).`;
    }
    return text;
  }

  // --- /why ---

  private resolveWhyTarget(arg: string): Resolution<{ record: EvaluationRecord; fallbackNote: boolean }> {
    const evals = this.ctx.ledger.evaluations();
    if (evals.length === 0) {
      return { ok: false, reply: "The ledger is empty — the Scout has not recorded any evaluation yet, so there is nothing to explain." };
    }
    const byTime = [...evals].sort((a, b) => (a.evaluation.evaluatedAt < b.evaluation.evaluatedAt ? 1 : -1));
    if (!arg) {
      const latestAlert = byTime.find((r) => r.evaluation.decision === "alert");
      if (latestAlert) return { ok: true, value: { record: latestAlert, fallbackNote: false } };
      return { ok: true, value: { record: byTime[0], fallbackNote: true } };
    }
    const exact = this.ctx.ledger.evaluationById(arg);
    if (exact) return { ok: true, value: { record: exact, fallbackNote: false } };
    if (arg.length >= 4) {
      const prefix = evals.filter((r) => r.evaluation.id.toLowerCase().startsWith(arg.toLowerCase()));
      if (prefix.length === 1) return { ok: true, value: { record: prefix[0], fallbackNote: false } };
      if (prefix.length > 1) {
        return { ok: false, reply: `"${arg}" matches ${prefix.length} evaluations — use a longer id prefix.` };
      }
    }
    const byPool = byTime.find((r) => r.evaluation.pool.poolAddress === arg);
    if (byPool) return { ok: true, value: { record: byPool, fallbackNote: false } };
    const byToken = byTime.find((r) => r.evaluation.pool.baseTokenAddress === arg);
    if (byToken) return { ok: true, value: { record: byToken, fallbackNote: false } };
    const needle = arg.toLowerCase();
    const byName = byTime.find(
      (r) =>
        r.evaluation.pool.name?.toLowerCase() === needle ||
        r.evaluation.token?.symbol?.toLowerCase() === needle,
    );
    if (byName) return { ok: true, value: { record: byName, fallbackNote: false } };
    return {
      ok: false,
      reply: `No ledger evaluation matches "${arg}". /why takes an evaluation id (or its prefix), a pool or token address, or a pool name from the ledger.`,
    };
  }

  private why(arg: string): string {
    const target = this.resolveWhyTarget(arg);
    if (!target.ok) return target.reply;
    const { record, fallbackNote } = target.value;
    const rechecks = this.ctx.ledger.rechecks().filter((r) => r.evaluationId === record.evaluation.id);
    const body = formatTelegramWhy(record, rechecks);
    return fallbackNote
      ? `No alerts yet — the Scout has not alerted so far. Explaining the most recent screen instead:\n\n${body}`
      : body;
  }
}
