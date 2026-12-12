/** Part A only — compact one-line summaries (see phase2-probe.ts for method). */
import { loadConfig, loadDotEnv } from "../src/config.js";
import { CoinGeckoClient } from "../src/client.js";

loadDotEnv();
const config = loadConfig();
if (!config.apiKey) throw new Error("COINGECKO_API_KEY not set.");
const cg = new CoinGeckoClient(config);

function scan(resources: any[]) {
  let absent = 0, presentNull = 0;
  const values: number[] = [];
  const lockKeys = new Set<string>();
  for (const r of resources) {
    const a = r?.attributes ?? {};
    if (!("locked_liquidity_percentage" in a)) absent++;
    else if (a.locked_liquidity_percentage === null) presentNull++;
    else if (typeof a.locked_liquidity_percentage === "number") values.push(a.locked_liquidity_percentage);
    const walk = (v: any): void => {
      if (!v || typeof v !== "object") return;
      for (const [k, val] of Object.entries(v)) {
        if (/lock/i.test(k)) lockKeys.add(k);
        if (typeof val === "object") walk(val);
      }
    };
    walk(r);
  }
  values.sort((x, y) => x - y);
  return {
    n: resources.length, absent, presentNull, presentValue: values.length,
    min: values[0] ?? null, median: values.length ? values[Math.floor(values.length / 2)] : null,
    max: values.length ? values[values.length - 1] : null, lockKeys: [...lockKeys],
  };
}

const np: any[] = [];
const addrs: string[] = [];
for (const page of [1, 2, 3]) {
  const { raw } = await cg.getNewPools(page);
  for (const r of raw?.data ?? []) {
    np.push(r);
    if (typeof r?.attributes?.address === "string" && addrs.length < 3) addrs.push(r.attributes.address);
  }
}
console.log("new_pools_list", JSON.stringify(scan(np)));

const mf = await cg.getMegafilter({});
console.log("megafilter_list", JSON.stringify(scan(mf.raw?.data ?? [])));

const singles: any[] = [];
for (const a of addrs) {
  const { raw } = await cg.getPool(a);
  if (raw?.data) singles.push(raw.data);
}
console.log("single_pool", JSON.stringify(scan(singles)));
console.log("requestsUsed", cg.requestLog.length);
