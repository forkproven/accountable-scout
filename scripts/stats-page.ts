/**
 * Stats page generator — regenerates the public track-record page from
 * the raw data files. Nothing on the page is hand-entered.
 *
 * Inputs (all optional; a missing file reads as empty, never as an error):
 *   SCOUT_MEASUREMENT_PATH  default ./data/survivor-measurement.jsonl
 *   SCOUT_LEDGER_PATH       via config (default ./data/ledger.jsonl)
 *   SCOUT_DISPATCH_PATH     default ./data/dispatch.jsonl (live-loop sends)
 * Output:
 *   SCOUT_STATS_OUT         default ./data/stats.html
 *
 * Run: npm run stats
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { Ledger } from "../src/ledger.js";
import { countDispatches, parseMeasurement, renderStatsPage } from "../src/stats.js";

loadDotEnv();
const config = loadConfig();

const readOrEmpty = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

const measurementPath = resolve(process.cwd(), process.env.SCOUT_MEASUREMENT_PATH ?? "./data/survivor-measurement.jsonl");
const dispatchPath = resolve(process.cwd(), process.env.SCOUT_DISPATCH_PATH ?? "./data/dispatch.jsonl");
const outPath = resolve(process.cwd(), process.env.SCOUT_STATS_OUT ?? "./data/stats.html");

const funnel = parseMeasurement(readOrEmpty(measurementPath));
const ledger = new Ledger(config.ledgerPath);
const dispatches = countDispatches(readOrEmpty(dispatchPath));

const html = renderStatsPage({
  funnel,
  ledgerStats: ledger.stats(),
  ledger,
  dispatches,
  alertThreshold: config.alertThreshold,
  generatedAt: new Date(),
});

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, html);
console.log(
  `stats page written: ${outPath} (${html.length} bytes) — ` +
    `screened=${funnel.poolsSeen} pre-gate rejects=${funnel.preGateRejects} ` +
    `evaluated=${funnel.fullEvaluations} survivors=${funnel.survivors} ` +
    `alerts=${ledger.stats().alerts} sent=${dispatches.alertsSent}`,
);
