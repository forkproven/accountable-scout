/**
 * CoinGecko / GeckoTerminal client.
 *
 * Two modes, one data model:
 *  - No COINGECKO_API_KEY: keyless public GeckoTerminal API
 *    (https://api.geckoterminal.com/api/v2) — works today, lower limits,
 *    no Megafilter / Top Holders, some security fields unpopulated.
 *  - COINGECKO_API_KEY set: CoinGecko pro API
 *    (https://pro-api.coingecko.com/api/v3) with the key sent ONLY as the
 *    `x-cg-pro-api-key` header — never in a URL (ILMU.md §1.1, §8).
 *
 * Client rules (ILMU.md §4, non-negotiable): self-imposed rate cap far
 * under the plan ceiling; exponential backoff with jitter on 429 honouring
 * Retry-After (errors cost rate budget, so backoff is the reliability
 * feature); every request logged (path + status + latency, no secrets).
 */
import { createHash } from "node:crypto";
import type { PoolSnapshot, TokenInfo, Trade, TxWindow, WindowKey } from "./types.js";
import type { ScoutConfig } from "./config.js";

export interface RequestLogEntry {
  path: string;
  status: number;
  latencyMs: number;
  at: string;
}

const WINDOWS: WindowKey[] = ["m5", "m15", "m30", "h1", "h6", "h24"];

export function numOrNull(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function stripNetworkPrefix(id: unknown): string | null {
  if (typeof id !== "string") return null;
  const i = id.indexOf("_");
  return i >= 0 ? id.slice(i + 1) : id;
}

/** Normalise one pool resource (works for list items and single-pool responses). */
export function normalizePool(raw: any): PoolSnapshot {
  const a = raw?.attributes ?? {};
  const rel = raw?.relationships ?? {};
  const tx: PoolSnapshot["transactions"] = {};
  const pc: PoolSnapshot["priceChangePct"] = {};
  const vol: PoolSnapshot["volumeUsd"] = {};
  for (const w of WINDOWS) {
    const t = a.transactions?.[w];
    if (t) {
      const win: TxWindow = {
        buys: numOrNull(t.buys),
        sells: numOrNull(t.sells),
        buyers: numOrNull(t.buyers),
        sellers: numOrNull(t.sellers),
      };
      tx[w] = win;
    }
    pc[w] = numOrNull(a.price_change_percentage?.[w]);
    vol[w] = numOrNull(a.volume_usd?.[w]);
  }
  return {
    poolAddress: typeof a.address === "string" ? a.address : stripNetworkPrefix(raw?.id) ?? "",
    name: typeof a.name === "string" ? a.name : null,
    baseTokenAddress: stripNetworkPrefix(rel.base_token?.data?.id),
    quoteTokenAddress: stripNetworkPrefix(rel.quote_token?.data?.id),
    dexId: stripNetworkPrefix(rel.dex?.data?.id),
    poolCreatedAt: typeof a.pool_created_at === "string" ? a.pool_created_at : null,
    priceUsd: numOrNull(a.base_token_price_usd),
    reserveInUsd: numOrNull(a.reserve_in_usd),
    fdvUsd: numOrNull(a.fdv_usd),
    marketCapUsd: numOrNull(a.market_cap_usd),
    lockedLiquidityPercentage: numOrNull(a.locked_liquidity_percentage),
    priceChangePct: pc,
    volumeUsd: vol,
    transactions: tx,
  };
}

/**
 * Authority fields arrive in two conventions:
 *  - CoinGecko Onchain API: the authority address, or JSON null when revoked.
 *  - Public GeckoTerminal: the strings "yes" / "no".
 * Both normalise to: value = address string when set, null when revoked;
 * known = false only when the key is absent from the payload entirely
 * (absent is unknown — and unknown never silently passes a gate).
 */
function normalizeAuthority(attrs: any, key: string): { value: string | null; known: boolean } {
  if (!attrs || !(key in attrs)) return { value: null, known: false };
  const v = attrs[key];
  if (v === null || v === "no" || v === false) return { value: null, known: true };
  if (v === "yes" || v === true) return { value: "yes", known: true };
  if (typeof v === "string" && v.length > 0) return { value: v, known: true };
  return { value: null, known: false };
}

function normalizeHoneypot(v: unknown): boolean | null {
  if (v === true || v === "yes") return true;
  if (v === false || v === "no") return false;
  return null; // "unknown", null, or absent
}

/** Normalise a Token Info resource (either API flavour). */
export function normalizeTokenInfo(raw: any, fallbackAddress = ""): TokenInfo {
  const a = raw?.attributes ?? {};
  const mint = normalizeAuthority(a, "mint_authority");
  const freeze = normalizeAuthority(a, "freeze_authority");
  const details = a.gt_score_details ?? null;
  const holders = a.holders ?? null;
  const websites: string[] = Array.isArray(a.websites)
    ? a.websites
        .map((w: any) => (typeof w === "string" ? w : typeof w?.url === "string" ? w.url : null))
        .filter((w: string | null): w is string => w !== null)
    : [];
  return {
    tokenAddress: typeof a.address === "string" ? a.address : fallbackAddress,
    name: typeof a.name === "string" ? a.name : null,
    symbol: typeof a.symbol === "string" ? a.symbol : null,
    gtScore: numOrNull(a.gt_score),
    gtScoreDetails: details
      ? {
          pool: numOrNull(details.pool),
          transaction: numOrNull(details.transaction),
          creation: numOrNull(details.creation),
          info: numOrNull(details.info),
          holders: numOrNull(details.holders),
        }
      : null,
    mintAuthority: mint.value,
    mintAuthorityKnown: mint.known,
    freezeAuthority: freeze.value,
    freezeAuthorityKnown: freeze.known,
    isHoneypot: normalizeHoneypot(a.is_honeypot),
    holdersCount: numOrNull(holders?.count),
    top10SharePct: numOrNull(holders?.distribution_percentage?.top_10),
    websites,
    twitterHandle: typeof a.twitter_handle === "string" ? a.twitter_handle : null,
    telegramHandle: typeof a.telegram_handle === "string" ? a.telegram_handle : null,
  };
}

export function normalizeTrade(raw: any): Trade {
  const a = raw?.attributes ?? {};
  return {
    blockTimestamp: typeof a.block_timestamp === "string" ? a.block_timestamp : null,
    kind: typeof a.kind === "string" ? a.kind : "unknown",
    fromAddress: typeof a.tx_from_address === "string" ? a.tx_from_address : null,
    volumeInUsd: numOrNull(a.volume_in_usd),
  };
}

export function hashPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export interface MegafilterParams {
  checks?: string[]; // e.g. ["no_honeypot", "good_gt_score", "has_social"]
  reserveInUsdMin?: number;
  buysMin?: number;
  buysDuration?: string; // e.g. "1h"
  poolCreatedHourMin?: number;
  poolCreatedHourMax?: number;
  sort?: string; // default "pool_created_at_desc" (the launchpad pattern)
  page?: number;
}

export class CoinGeckoClient {
  readonly mode: "pro" | "keyless";
  readonly requestLog: RequestLogEntry[] = [];
  private lastRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private config: ScoutConfig,
    private fetchFn: typeof fetch = fetch,
  ) {
    this.mode = config.apiKey ? "pro" : "keyless";
  }

  private get baseUrl(): string {
    return this.mode === "pro"
      ? "https://pro-api.coingecko.com/api/v3"
      : "https://api.geckoterminal.com/api/v2";
  }

  private path(proPath: string, keylessPath: string): string {
    return this.mode === "pro" ? proPath : keylessPath;
  }

  /** Serialised token-bucket: at most config.maxRpm request starts per minute. */
  private async throttle(): Promise<void> {
    const minInterval = 60_000 / Math.max(1, this.config.maxRpm);
    const run = this.queue.then(async () => {
      const wait = this.lastRequestAt + minInterval - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRequestAt = Date.now();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async getJson(path: string): Promise<any> {
    const url = this.baseUrl + path;
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.mode === "pro" && this.config.apiKey) {
      headers["x-cg-pro-api-key"] = this.config.apiKey;
    }
    let attempt = 0;
    for (;;) {
      await this.throttle();
      const started = Date.now();
      const res = await this.fetchFn(url, { headers });
      this.requestLog.push({ path, status: res.status, latencyMs: Date.now() - started, at: new Date().toISOString() });
      if (res.ok) return res.json();
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= 3) {
        throw new Error(`GET ${path} failed with HTTP ${res.status}`);
      }
      const retryAfter = Number(res.headers.get("retry-after"));
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : Math.min(30_000, 2 ** attempt * 1000) + Math.random() * 500;
      attempt++;
      await new Promise((r) => setTimeout(r, backoff));
    }
  }

  async getNewPools(page = 1): Promise<{ pools: PoolSnapshot[]; raw: any }> {
    const p = this.path(
      `/onchain/networks/solana/new_pools?page=${page}&include=base_token,quote_token,dex`,
      `/networks/solana/new_pools?page=${page}&include=base_token,quote_token,dex`,
    );
    const raw = await this.getJson(p);
    return { pools: (raw?.data ?? []).map(normalizePool), raw };
  }

  async getPool(poolAddress: string): Promise<{ pool: PoolSnapshot; raw: any }> {
    const p = this.path(
      `/onchain/networks/solana/pools/${poolAddress}?include=base_token,quote_token,dex`,
      `/networks/solana/pools/${poolAddress}?include=base_token,quote_token,dex`,
    );
    const raw = await this.getJson(p);
    return { pool: normalizePool(raw?.data), raw };
  }

  async getTokenInfo(tokenAddress: string): Promise<{ token: TokenInfo; raw: any }> {
    const p = this.path(
      `/onchain/networks/solana/tokens/${tokenAddress}/info`,
      `/networks/solana/tokens/${tokenAddress}/info`,
    );
    const raw = await this.getJson(p);
    return { token: normalizeTokenInfo(raw?.data, tokenAddress), raw };
  }

  async getPoolTrades(poolAddress: string): Promise<{ trades: Trade[]; raw: any }> {
    const p = this.path(
      `/onchain/networks/solana/pools/${poolAddress}/trades`,
      `/networks/solana/pools/${poolAddress}/trades`,
    );
    const raw = await this.getJson(p);
    return { trades: (raw?.data ?? []).map(normalizeTrade), raw };
  }

  async getTrendingPools(): Promise<{ pools: PoolSnapshot[]; raw: any }> {
    const p = this.path(
      `/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex`,
      `/networks/solana/trending_pools?include=base_token,quote_token,dex`,
    );
    const raw = await this.getJson(p);
    return { pools: (raw?.data ?? []).map(normalizePool), raw };
  }

  /**
   * Megafilter discovery (Analyst plan only). The security `checks` and the
   * numeric floors run server-side, so pools returned by a query that asked
   * for a check have passed that check. Throws in keyless mode.
   */
  async getMegafilter(params: MegafilterParams): Promise<{ pools: PoolSnapshot[]; raw: any }> {
    if (this.mode !== "pro") {
      throw new Error("Megafilter requires the CoinGecko Analyst plan (COINGECKO_API_KEY not set).");
    }
    const q = new URLSearchParams({ networks: "solana", sort: params.sort ?? "pool_created_at_desc" });
    if (params.checks?.length) q.set("checks", params.checks.join(","));
    if (params.reserveInUsdMin !== undefined) q.set("reserve_in_usd_min", String(params.reserveInUsdMin));
    if (params.buysMin !== undefined) q.set("buys_min", String(params.buysMin));
    if (params.buysDuration) q.set("buys_duration", params.buysDuration);
    if (params.poolCreatedHourMin !== undefined) q.set("pool_created_hour_min", String(params.poolCreatedHourMin));
    if (params.poolCreatedHourMax !== undefined) q.set("pool_created_hour_max", String(params.poolCreatedHourMax));
    if (params.page !== undefined) q.set("page", String(params.page));
    q.set("include", "base_token,quote_token,dex");
    const raw = await this.getJson(`/onchain/pools/megafilter?${q.toString()}`);
    return { pools: (raw?.data ?? []).map(normalizePool), raw };
  }
}
