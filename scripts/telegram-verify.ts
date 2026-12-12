/**
 * Telegram delivery verification (Phase 2) — the getMe check.
 *
 * Verifies that TELEGRAM_BOT_TOKEN in .env belongs to the intended bot
 * (@AccountableScoutBot) and reports whether TELEGRAM_CHAT_ID is
 * configured. Sends NOTHING. The token is never printed.
 *
 * Run: NODE_USE_ENV_PROXY=1 npx tsx scripts/telegram-verify.ts
 */
import { loadConfig, loadDotEnv } from "../src/config.js";
import { TelegramClient } from "../src/telegram.js";

loadDotEnv();
const config = loadConfig();

if (!config.telegramBotToken) {
  console.log("TELEGRAM_BOT_TOKEN: not configured");
  process.exit(1);
}
console.log("TELEGRAM_BOT_TOKEN: configured (value not shown)");
console.log(`TELEGRAM_CHAT_ID: ${config.telegramChatId ? "configured" : "NOT configured — delivery target missing"}`);

const client = new TelegramClient(config);
const me = await client.getMe();
console.log(`getMe OK: @${me.username} (id ${me.id}, name "${me.firstName}")`);
console.log(`canJoinGroups=${me.canJoinGroups} canReadAllGroupMessages=${me.canReadAllGroupMessages}`);
if (me.username !== "AccountableScoutBot") {
  console.log(`WARNING: expected @AccountableScoutBot, token belongs to @${me.username}`);
  process.exit(2);
}
console.log("Bot identity matches @AccountableScoutBot.");
