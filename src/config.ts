/**
 * Configuration. Everything comes from the environment.
 * The API key is read here and ONLY here; it is sent as a request header by
 * the client and never appears in a URL, a log line, or a stored record.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type Preset = "standard" | "conservative" | "degen";

export interface ScoutConfig {
  apiKey: string | null;
  preset: Preset;
  alertThreshold: number;
  liquidityFloorUsd: number;
  gtScoreFloor: number;
  maxRpm: number;
  ledgerPath: string;
  rejectSamplePct: number;
  /** Telegram Bot API token (Phase 2 delivery). Read from env only; never logged. */
  telegramBotToken: string | null;
  /** Telegram chat/channel id alerts are posted to. Null = delivery not configured. */
  telegramChatId: string | null;
}

const PRESET_DEFAULTS: Record<Preset, { alertThreshold: number; liquidityFloorUsd: number }> = {
  standard: { alertThreshold: 65, liquidityFloorUsd: 10_000 },
  conservative: { alertThreshold: 75, liquidityFloorUsd: 25_000 },
  degen: { alertThreshold: 65, liquidityFloorUsd: 5_000 },
};

/** Minimal .env loader (KEY=VALUE lines) so the project has zero runtime deps. */
export function loadDotEnv(path = resolve(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

function num(v: string | undefined, fallback: number): number {
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ScoutConfig {
  const presetRaw = (env.SCOUT_PRESET ?? "standard").toLowerCase();
  const preset: Preset =
    presetRaw === "conservative" || presetRaw === "degen" ? presetRaw : "standard";
  const d = PRESET_DEFAULTS[preset];
  return {
    apiKey: env.COINGECKO_API_KEY?.trim() ? env.COINGECKO_API_KEY.trim() : null,
    preset,
    alertThreshold: num(env.SCOUT_ALERT_THRESHOLD, d.alertThreshold),
    liquidityFloorUsd: d.liquidityFloorUsd,
    // GT Score floor: the Megafilter `good_gt_score` check is CoinGecko's own
    // floor server-side; for local evaluation we record the numeric value and
    // apply 40 — the floor independent practitioners converge on (ILMU.md S12).
    gtScoreFloor: 40,
    maxRpm: num(env.SCOUT_MAX_RPM, 120),
    ledgerPath: env.SCOUT_LEDGER_PATH ?? "./data/ledger.jsonl",
    rejectSamplePct: num(env.SCOUT_REJECT_SAMPLE_PCT, 20),
    telegramBotToken: env.TELEGRAM_BOT_TOKEN?.trim() ? env.TELEGRAM_BOT_TOKEN.trim() : null,
    telegramChatId: env.TELEGRAM_CHAT_ID?.trim() ? env.TELEGRAM_CHAT_ID.trim() : null,
  };
}
