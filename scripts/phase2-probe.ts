/**
 * Phase 2 live-key verification probe (ILMU.md §9, first live-key tasks).
 *
 * Part A — `locked_liquidity_percentage`: where does the field live in Pro
 * API payloads, and is it populated (non-null) on fresh Solana pools?
 * Inspects RAW payloads (absent vs present-null vs present-value are three
 * different facts; the normalised model collapses the first two).
 *
 * Part B — Megafilter `checks` semantics: compares Token Info ground truth
 * (gt_score, is_honeypot) for pools returned with and without
 * `checks=no_honeypot` / `checks=good_gt_score`.
 *
 * Prints a compact JSON summary. Spends ~30 credits. Run:
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/phase2-probe.ts
 */
import { loadConfig, loadDotEnv } from "../src/config.js";
import { CoinGeckoClient } from "../src/client.js";

loadDotEnv();
const config = loadConfig();
if (!config.apiKey) throw new Error("COINGECKO_API_KEY not set — probe requires pro mode.");
const cg = new CoinGeckoClient(config);

interface FieldStat {
  n: number;
  absent: number;
  presentNull: number;
  presentValue: number;
  values: number[];
  otherLockKeys: Record<string, number>;
}

function newStat(): FieldStat {
  return { n: 0, absent: 0, presentNull: 0, presentValue: 0, values: [], otherLockKeys: {} };
}

function scanPoolResource(stat: FieldStat, resource: any): void {
  const attrs = resource?.attributes ?? {};
  stat.n++;
  if (!("locked_liquidity_percentage" in attrs)) stat.absent++;
  else if (attrs.locked_liquidity_percentage === null) stat.presentNull++;
  else {
    stat.presentValue++;
    if (typeof attrs.locked_liquidity_percentage === "number") stat.values.push(attrs.locked_liquidity_percentage);
  }
  // Hunt for the fact under any other key, anywhere in the resource.
  const seen = new Set<string>();
  const walk = (v: any, path: string): void => {
    if (!v || typeof v !== "object") return;
    for (const [k, val] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      if (/lock/i.test(k) && k !== "locked_liquidity_percentage" && !seen.has(p)) {
        seen.add(p);
        stat.otherLockKeys[p] = (stat.otherLockKeys[p] ?? 0) + 1;
      }
      if (typeof val === "object") walk(val, p);
    }
  };
  walk(resource, "");
}

function summariseStat(s: FieldStat) {
  const sorted = [...s.values].sort((a, b) => a - b);
  return {
    n: s.n,
    absent: s.absent,
    presentNull: s.presentNull,
    presentValue: s.presentValue,
    nonNullPct: s.n ? Math.round((1000 * s.presentValue) / s.n) / 10 : null,
    valueMin: sorted.length ? sorted[0] : null,
    valueMedian: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    valueMax: sorted.length ? sorted[sorted.length - 1] : null,
    otherLockKeys: s.otherLockKeys,
  };
}

// ---------- Part A: locked_liquidity_percentage ----------
const statNewPools = newStat();
const samplePoolAddresses: string[] = [];
for (const page of [1, 2, 3]) {
  const { raw } = await cg.getNewPools(page);
  for (const r of raw?.data ?? []) {
    scanPoolResource(statNewPools, r);
    const addr = r?.attributes?.address;
    if (typeof addr === "string" && samplePoolAddresses.length < 3) samplePoolAddresses.push(addr);
  }
}

const statMegafilterList = newStat();
{
  const { raw } = await cg.getMegafilter({});
  for (const r of raw?.data ?? []) scanPoolResource(statMegafilterList, r);
}

const statSinglePool = newStat();
for (const addr of samplePoolAddresses) {
  const { raw } = await cg.getPool(addr);
  if (raw?.data) scanPoolResource(statSinglePool, raw.data);
}

// ---------- Part B: Megafilter checks semantics ----------
async function megafilterTokenAddresses(checks?: string[]): Promise<string[]> {
  const { pools } = await cg.getMegafilter(checks ? { checks } : {});
  const out: string[] = [];
  for (const p of pools) {
    if (p.baseTokenAddress && !out.includes(p.baseTokenAddress)) out.push(p.baseTokenAddress);
    if (out.length >= 8) break;
  }
  return out;
}

const baselineAddrs = await megafilterTokenAddresses(undefined);
const noHoneypotAddrs = await megafilterTokenAddresses(["no_honeypot"]);
const goodScoreAddrs = await megafilterTokenAddresses(["good_gt_score"]);

const infoCache = new Map<string, { gtScore: number | null; isHoneypot: boolean | null }>();
async function tokenTruth(addr: string) {
  if (!infoCache.has(addr)) {
    const { token } = await cg.getTokenInfo(addr);
    infoCache.set(addr, { gtScore: token.gtScore, isHoneypot: token.isHoneypot });
  }
  return infoCache.get(addr)!;
}

async function setTruth(addrs: string[]) {
  const rows = [];
  for (const a of addrs) {
    const t = await tokenTruth(a);
    rows.push({ addr: a.slice(0, 8) + "…", gtScore: t.gtScore, isHoneypot: t.isHoneypot });
  }
  const scores = rows.map((r) => r.gtScore).filter((v): v is number => v !== null).sort((x, y) => x - y);
  return {
    n: rows.length,
    gtScoreMin: scores.length ? scores[0] : null,
    gtScoreMedian: scores.length ? scores[Math.floor(scores.length / 2)] : null,
    gtScoreMax: scores.length ? scores[scores.length - 1] : null,
    honeypotTrue: rows.filter((r) => r.isHoneypot === true).length,
    honeypotFalse: rows.filter((r) => r.isHoneypot === false).length,
    honeypotUnknown: rows.filter((r) => r.isHoneypot === null).length,
    rows,
  };
}

const baselineTruth = await setTruth(baselineAddrs);
const noHoneypotTruth = await setTruth(noHoneypotAddrs);
const goodScoreTruth = await setTruth(goodScoreAddrs);

console.log(
  JSON.stringify(
    {
      mode: cg.mode,
      requestsUsed: cg.requestLog.length,
      partA_lockedLiquidityPercentage: {
        newPoolsList: summariseStat(statNewPools),
        megafilterList: summariseStat(statMegafilterList),
        singlePool: summariseStat(statSinglePool),
      },
      partB_megafilterChecks: {
        baselineNoChecks: baselineTruth,
        checksNoHoneypot: noHoneypotTruth,
        checksGoodGtScore: goodScoreTruth,
      },
    },
    null,
    2,
  ),
);
