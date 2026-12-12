/**
 * CLI entry.
 *   npm run demo                 — screen the newest live pool end-to-end (keyless API)
 *   npm run screen -- <poolAddr> — screen one pool by address
 * Both are read-only against the API and append the evaluation to the
 * ledger (SCOUT_LEDGER_PATH). In networks that need a proxy, run with
 * NODE_USE_ENV_PROXY=1 so Node's fetch honours HTTP(S)_PROXY.
 */
import { loadConfig, loadDotEnv } from "./config.js";
import { CoinGeckoClient, hashPayload } from "./client.js";
import { RugCheckClient } from "./rugcheck.js";
import { buildEvaluationRecord, evaluatePool } from "./screen.js";
import { Ledger } from "./ledger.js";
import { formatEvaluation } from "./format.js";

async function screenPool(poolAddress: string | null): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  const cg = new CoinGeckoClient(config);
  const rc = new RugCheckClient();

  let poolAddr = poolAddress;
  if (!poolAddr) {
    const { pools } = await cg.getNewPools(1);
    if (pools.length === 0) throw new Error("new_pools returned no pools");
    poolAddr = pools[0].poolAddress;
  }
  const { pool, raw: poolRaw } = await cg.getPool(poolAddr);
  const tokenAddr = pool.baseTokenAddress;
  const [tokenRes, tradesRes, trendingRes] = await Promise.all([
    tokenAddr ? cg.getTokenInfo(tokenAddr) : Promise.resolve(null),
    cg.getPoolTrades(poolAddr),
    cg.getTrendingPools().catch(() => null),
  ]);
  const rugcheck = tokenAddr ? await rc.getReport(tokenAddr) : null;

  const ev = evaluatePool(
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

  const ledger = new Ledger(config.ledgerPath);
  ledger.appendEvaluation(buildEvaluationRecord(ev, config));
  console.log(formatEvaluation(ev));
  console.log(`\nLedger: ${config.ledgerPath} (${ledger.evaluations().length} evaluations recorded)`);
  console.log(`Client mode: ${cg.mode}; requests this run: ${cg.requestLog.length}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "demo") {
  await screenPool(null);
} else if (cmd === "screen" && arg) {
  await screenPool(arg);
} else {
  console.error("Usage: scout demo | scout screen <poolAddress>");
  process.exit(2);
}
