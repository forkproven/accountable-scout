/**
 * Bot command runner — serves /screen and /why (src/commands.ts).
 *
 * Modes:
 *   --updates <file.json>   Dry-run replay: read Bot API updates from a
 *                           JSON file (raw Telegram shape or this
 *                           project's normalised shape), print the
 *                           replies, send NOTHING. No token needed.
 *   (token set, no --live)  Peek: one getUpdates fetch, replies printed,
 *                           nothing sent and nothing acknowledged
 *                           server-side (the offset is never passed back).
 *                           Handlers DO execute — a peeked /screen really
 *                           screens and appends to the ledger, exactly
 *                           like the live loop's dry-run mode; only the
 *                           replies are withheld.
 *   --live                  Poll getUpdates and actually send replies.
 *                           Requires TELEGRAM_BOT_TOKEN.
 *
 * /screen runs the production fetch pipeline (CoinGecko + RugCheck), so
 * even a replayed /screen performs live API reads; it appends its
 * evaluation to the ledger, like every Scout screen. The alert loop
 * (scripts/live-scout.ts) is untouched by this runner — commands and
 * alerts are separate processes sharing only the ledger.
 *
 * Run: NODE_USE_ENV_PROXY=1 npx tsx scripts/bot-commands.ts --updates updates.json
 *      NODE_USE_ENV_PROXY=1 npx tsx scripts/bot-commands.ts --live
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { Ledger } from "../src/ledger.js";
import { BotCommandService, createLiveScreenPool } from "../src/commands.js";
import { TelegramClient, type TelegramUpdate } from "../src/telegram.js";

loadDotEnv();
const config = loadConfig();
const args = process.argv.slice(2);
const LIVE = args.includes("--live");
const updatesIdx = args.indexOf("--updates");

const service = new BotCommandService({
  config,
  ledger: new Ledger(config.ledgerPath),
  screenPool: createLiveScreenPool(config),
});

/** Accept both the raw Bot API update shape and the normalised one. */
function normalise(raw: any): TelegramUpdate {
  if (typeof raw?.updateId === "number") return raw as TelegramUpdate;
  const m = raw?.message;
  return {
    updateId: raw?.update_id ?? 0,
    message: m
      ? {
          messageId: m.message_id ?? 0,
          chatId: String(m.chat?.id ?? ""),
          text: m.text ?? null,
          fromUsername: m.from?.username ?? null,
        }
      : null,
  };
}

if (updatesIdx >= 0) {
  const file = args[updatesIdx + 1];
  if (!file) {
    console.error("--updates needs a file path");
    process.exit(2);
  }
  const updates = (JSON.parse(readFileSync(resolve(file), "utf8")) as unknown[]).map(normalise);
  const { replies } = await service.handleUpdates(updates);
  for (const r of replies) {
    console.log(`[DRY-RUN] reply to chat ${r.chatId}:\n${r.text}\n---`);
  }
  console.log(`replayed ${updates.length} update(s), ${replies.length} repl(ies), nothing sent.`);
} else if (!config.telegramBotToken) {
  console.log(
    "TELEGRAM_BOT_TOKEN is not configured — live polling is unavailable.\n" +
      "The handlers themselves are token-free: replay exported updates with --updates <file.json>, " +
      "or exercise them via the test suite (npm test).",
  );
} else {
  const client = new TelegramClient(config);
  if (!LIVE) {
    const updates = await client.getUpdates();
    const { replies } = await service.handleUpdates(updates);
    for (const r of replies) {
      console.log(`[DRY-RUN] would reply to chat ${r.chatId}:\n${r.text}\n---`);
    }
    console.log(`peeked ${updates.length} update(s), ${replies.length} repl(ies), nothing sent or acknowledged.`);
  } else {
    let offset: number | undefined;
    console.log("bot-commands: LIVE polling started (Ctrl-C to stop).");
    for (;;) {
      try {
        const updates = await client.getUpdates(offset, 25);
        const { nextOffset } = await service.handleUpdates(updates, (chatId, text) =>
          client.sendMessage(chatId, text).then(() => undefined),
        );
        if (nextOffset !== undefined) offset = nextOffset;
      } catch (err) {
        console.error(`poll failed: ${String(err).slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
  }
}
