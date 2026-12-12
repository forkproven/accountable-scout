/**
 * Phase 2 live loop — the Accountable Scout running unattended.
 *
 * Each cycle:
 *   1. Processes due +1h/+24h re-checks from the ledger FIRST (the
 *      accountability posts are the product; they are never starved by
 *      discovery), appends the RecheckRecord, and dispatches the verdict.
 *   2. Discovers new pools (Megafilter sampling across the G9 age window,
 *      same method as the survivor-measurement runner), runs the payload
 *      pre-gates, and fully evaluates survivors the production way —
 *      RugCheck fetched for every finalist, exactly as src/index.ts does.
 *      Every evaluation is appended to the append-only ledger; alerts are
 *      dispatched to Telegram.
 *
 * Delivery gate: messages are SENT only when all three hold —
 *   --live is passed, TELEGRAM_BOT_TOKEN is set, TELEGRAM_CHAT_ID is set.
 * Otherwise the loop runs in dry-run: formatted posts are printed to
 * stdout with a [DRY-RUN] marker and recorded in data/dispatch.jsonl
 * with "dryRun": true. The ledger is written identically in both modes —
 * the track record does not depend on the delivery surface.
 *
 * Run (dry-run, one cycle):  NODE_USE_ENV_PROXY=1 npx tsx scripts/live-scout.ts --once
 * Run (live, detached):      NODE_USE_ENV_PROXY=1 nohup setsid npx tsx scripts/live-scout.ts --live &
 * Env: SCOUT_LIVE_CYCLE_MIN (default 15)
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { CoinGeckoClient, hashPayload } from "../src/client.js";
import { RugCheckClient } from "../src/rugcheck.js";
import { Ledger } from "../src/ledger.js";
import { buildEvaluationRecord, buildRecheckRecord, evaluatePool } from "../src/screen.js";
import { formatTelegramAlert, formatTelegramVerdict } from "../src/format.js";
import { TelegramClient } from "../src/telegram.js";
import type { PoolSnapshot } from "../src/types.js";

loadDotEnv();
const config = loadConfig();
const args = new Set(process.argv.slice(2));
const LIVE = args.has("--live");
const ONCE = args.has("--once");
const CYCLE_MS = Math.max(1, Number(process.env.SCOUT_LIVE_CYCLE_MIN ?? 15)) * 60_000;
const TARGET_AGES_MIN = [15, 45, 90, 180, 300];
const MAX_SAMPLE_PAGE = 1000;
const DISPATCH_PATH = resolve(process.cwd(), "./data/dispatch.jsonl");
mkdirSync(dirname(DISPATCH_PATH), { recursive: true });

const cg = new CoinGeckoClient(config);
const rc = new RugCheckClient();
const ledger = new Ledger(config.ledgerPath);
const telegram =
  LIVE && config.telegramBotToken && config.telegramChatId ? new TelegramClient(config) : null;

function logDispatch(surface: string, evaluationId: string, text: string, messageId: number | null): void {
  appendFileSync(
    DISPATCH_PATH,
    JSON.stringify({
      at: new Date().toISOString(),
      kind: "dispatch",
      surface,
      evaluationId,
      dryRun: telegram === null,
      messageId,
      chars: text.length,
    }) + "\n",
  );
}

async function dispatch(surface: "alert" | "verdict", evaluationId: string, text: string): Promise<void> {
  if (telegram && config.telegramChatId) {
    const messageId = await telegram.sendMessage(config.telegramChatId, text);
    logDispatch(surface, evaluationId, text, messageId);
    console.log(`[live] posted ${surface} for ${evaluationId} (message ${messageId})`);
  } else {
    logDispatch(surface, evaluationId, text, null);
    console.log(`[DRY-RUN] would post ${surface} for ${evaluationId}:\n${text}\n---`);
  }
}

/** Payload-only pre-gates: G9 (age 5min–6h), G5 (reserve floor), G8 (h1 activity). */
function preGate(pool: PoolSnapshot, now: Date): boolean {
  const created = pool.poolCreatedAt ? Date.parse(pool.poolCreatedAt) : NaN;
  const ageMin = Number.isFinite(created) ? (now.getTime() - created) / 60_000 : NaN;
  if (!Number.isFinite(ageMin) || ageMin < 5 || ageMin > 360) return false;
  if (pool.reserveInUsd === null || pool.reserveInUsd < config.liquidityFloorUsd) return false;
  const h1 = pool.transactions.h1;
  if (!h1 || h1.buys === null || h1.buyers === null || h1.buys < 30 || h1.buyers < 15) return false;
  return true;
}

async function processDueRechecks(): Promise<number> {
  const due = ledger.dueRechecks(new Date());
  let done = 0;
  for (const { evaluation, horizon } of due) {
    try {
      const { pool } = await cg.getPool(evaluation.evaluation.pool.poolAddress);
      const rec = buildRecheckRecord(evaluation, horizon, pool, new Date());
      ledger.appendRecheck(rec);
      await dispatch("verdict", evaluation.evaluation.id, formatTelegramVerdict(evaluation, rec));
      done++;
    } catch (err) {
      console.error(`recheck failed for ${evaluation.evaluation.id} ${horizon}: ${String(err).slice(0, 160)}`);
    }
  }
  return done;
}

async function discoveryCycle(seen: Set<string>): Promise<void> {
  const first = await cg.getMegafilter({ page: 1 });
  const now = new Date();
  const agesMin = first.pools
    .map((p) => (p.poolCreatedAt ? (now.getTime() - Date.parse(p.poolCreatedAt)) / 60_000 : NaN))
    .filter(Number.isFinite);
  const span = agesMin.length >= 2 ? Math.max(...agesMin) - Math.min(...agesMin) : NaN;
  const minutesPerPage = Number.isFinite(span) && span >= 0.05 ? span : 0.6;
  const pageSet = new Set<number>([1]);
  for (const target of TARGET_AGES_MIN) {
    pageSet.add(Math.min(MAX_SAMPLE_PAGE, Math.max(2, Math.round(target / minutesPerPage))));
  }
  const byAddress = new Map<string, PoolSnapshot>();
  for (const p of first.pools) byAddress.set(p.poolAddress, p);
  for (const page of [...pageSet].sort((a, b) => a - b).slice(1)) {
    const { pools: more } = await cg.getMegafilter({ page });
    for (const p of more) if (!byAddress.has(p.poolAddress)) byAddress.set(p.poolAddress, p);
  }
  const trending = await cg.getTrendingPools().catch(() => null);
  const trendingSet = new Set((trending?.pools ?? []).map((p) => p.poolAddress));

  let fresh = 0;
  let evaluated = 0;
  let alerts = 0;
  for (const pool of byAddress.values()) {
    if (seen.has(pool.poolAddress)) continue;
    seen.add(pool.poolAddress);
    fresh++;
    if (!preGate(pool, now)) continue;
    try {
      const { pool: fullPool, raw: poolRaw } = await cg.getPool(pool.poolAddress);
      const tokenAddr = fullPool.baseTokenAddress;
      const [tokenRes, tradesRes, rugcheck] = await Promise.all([
        tokenAddr ? cg.getTokenInfo(tokenAddr) : Promise.resolve(null),
        cg.getPoolTrades(pool.poolAddress),
        tokenAddr ? rc.getReport(tokenAddr) : Promise.resolve(null),
      ]);
      const ev = evaluatePool(
        {
          pool: fullPool,
          token: tokenRes?.token ?? null,
          trades: tradesRes.trades,
          rugcheck,
          trendingPoolAddresses: trendingSet,
          sourceHashes: {
            pool: hashPayload(poolRaw),
            ...(tokenRes ? { tokenInfo: hashPayload(tokenRes.raw) } : {}),
            trades: hashPayload(tradesRes.raw),
          },
        },
        config,
      );
      ledger.appendEvaluation(buildEvaluationRecord(ev, config));
      evaluated++;
      if (ev.decision === "alert") {
        alerts++;
        await dispatch("alert", ev.id, formatTelegramAlert(ev));
      }
    } catch (err) {
      console.error(`evaluation failed for ${pool.poolAddress}: ${String(err).slice(0, 160)}`);
    }
  }
  console.log(
    `cycle: fresh=${fresh} evaluated=${evaluated} alerts=${alerts} mode=${cg.mode} ` +
      `delivery=${telegram ? "LIVE" : "DRY-RUN"} threshold=${config.alertThreshold}`,
  );
}

async function main(): Promise<void> {
  const seen = new Set(ledger.evaluations().map((r) => r.evaluation.pool.poolAddress));
  console.log(
    `live-scout start: mode=${cg.mode} preset=${config.preset} threshold=${config.alertThreshold} ` +
      `delivery=${telegram ? "LIVE" : "DRY-RUN"} ledger=${config.ledgerPath} alreadyScreened=${seen.size}`,
  );
  if (LIVE && !telegram) {
    console.error("--live passed but Telegram is not fully configured (need TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID); running DRY-RUN.");
  }
  for (;;) {
    try {
      const rechecked = await processDueRechecks();
      if (rechecked > 0) console.log(`rechecks processed: ${rechecked}`);
      await discoveryCycle(seen);
    } catch (err) {
      console.error(`cycle failed: ${String(err).slice(0, 200)}`);
    }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, CYCLE_MS));
  }
}

await main();
