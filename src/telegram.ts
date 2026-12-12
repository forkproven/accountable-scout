/**
 * Telegram Bot API client — Phase 2 alert delivery.
 *
 * The bot token comes from the environment (TELEGRAM_BOT_TOKEN) via
 * config.ts and is used only in the Bot API request path, which is how
 * the Telegram API is designed. The token is never written to a log
 * line, a ledger record, or an error message: errors are reported by
 * HTTP status and Telegram's `description` field only.
 *
 * Delivery discipline: callers decide whether sending is live. This
 * client only sends when `sendMessage` is actually invoked — the live
 * loop (scripts/live-scout.ts) gates that behind an explicit --live
 * flag plus a configured chat id, and defaults to dry-run.
 */
import type { ScoutConfig } from "./config.js";

export interface TelegramBotIdentity {
  id: number;
  username: string | null;
  firstName: string | null;
  canJoinGroups: boolean | null;
  canReadAllGroupMessages: boolean | null;
}

/** The slice of a Bot API update the command handlers consume. */
export interface TelegramMessage {
  messageId: number;
  chatId: string;
  text: string | null;
  fromUsername: string | null;
}

export interface TelegramUpdate {
  updateId: number;
  message: TelegramMessage | null;
}

interface BotApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export class TelegramClient {
  private token: string;

  constructor(config: ScoutConfig) {
    if (!config.telegramBotToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }
    this.token = config.telegramBotToken;
  }

  private async call<T>(method: string, body?: Record<string, unknown>): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    let parsed: BotApiResponse<T> | null = null;
    try {
      parsed = (await res.json()) as BotApiResponse<T>;
    } catch {
      // Non-JSON response: fall through to the status-only error below.
    }
    if (!res.ok || !parsed?.ok || parsed.result === undefined) {
      // Deliberately excludes the request URL (it carries the token).
      throw new Error(
        `Telegram ${method} failed: HTTP ${res.status}` +
          (parsed?.description ? ` — ${parsed.description}` : ""),
      );
    }
    return parsed.result;
  }

  /** Verify the token and return the bot's public identity (no sends). */
  async getMe(): Promise<TelegramBotIdentity> {
    const me = await this.call<{
      id: number;
      username?: string;
      first_name?: string;
      can_join_groups?: boolean;
      can_read_all_group_messages?: boolean;
    }>("getMe");
    return {
      id: me.id,
      username: me.username ?? null,
      firstName: me.first_name ?? null,
      canJoinGroups: me.can_join_groups ?? null,
      canReadAllGroupMessages: me.can_read_all_group_messages ?? null,
    };
  }

  /** Post a plain-text message. Returns the Telegram message id. */
  async sendMessage(chatId: string, text: string): Promise<number> {
    const msg = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    });
    return msg.message_id;
  }

  /**
   * Fetch pending updates (Bot API getUpdates) for the command surface
   * (/screen, /why — see src/commands.ts). Long-polling is the caller's
   * choice via timeoutSec. Only message updates are normalised; edits,
   * channel posts and service events come back with message = null and
   * are ignored by the handlers. Receiving an update with an offset
   * acknowledges all earlier ones server-side.
   */
  async getUpdates(offset?: number, timeoutSec = 0): Promise<TelegramUpdate[]> {
    const body: Record<string, unknown> = { allowed_updates: ["message"] };
    if (offset !== undefined) body.offset = offset;
    if (timeoutSec > 0) body.timeout = timeoutSec;
    const raw = await this.call<
      {
        update_id: number;
        message?: {
          message_id: number;
          chat: { id: number };
          text?: string;
          from?: { username?: string };
        };
      }[]
    >("getUpdates", body);
    return raw.map((u) => ({
      updateId: u.update_id,
      message: u.message
        ? {
            messageId: u.message.message_id,
            chatId: String(u.message.chat.id),
            text: u.message.text ?? null,
            fromUsername: u.message.from?.username ?? null,
          }
        : null,
    }));
  }
}
