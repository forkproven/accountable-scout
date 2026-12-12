/**
 * Core data model for The Accountable Scout.
 *
 * Shapes mirror the CoinGecko Onchain / GeckoTerminal API data model
 * (the keyless public GeckoTerminal API and the Analyst-plan CoinGecko API
 * return the same resource shapes). Fields that a given data source may not
 * populate are nullable AND carry a `known` marker where "absent" must be
 * distinguished from "present and null" (authorities: null = revoked is a
 * PASS fact; field absent = unknown, which is never silently passed).
 */

export interface PoolSnapshot {
  poolAddress: string;
  name: string | null;
  baseTokenAddress: string | null;
  quoteTokenAddress: string | null;
  dexId: string | null;
  /** ISO timestamp of pool creation. */
  poolCreatedAt: string | null;
  /** Base token price in USD at snapshot time. */
  priceUsd: number | null;
  reserveInUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  /** Locked/burned share of LP, percent 0-100. Null when the source does not populate it. */
  lockedLiquidityPercentage: number | null;
  priceChangePct: Partial<Record<WindowKey, number | null>>;
  volumeUsd: Partial<Record<WindowKey, number | null>>;
  transactions: Partial<Record<WindowKey, TxWindow | undefined>>;
}

export type WindowKey = "m5" | "m15" | "m30" | "h1" | "h6" | "h24";

export interface TxWindow {
  buys: number | null;
  sells: number | null;
  buyers: number | null;
  sellers: number | null;
}

export interface TokenInfo {
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
  gtScore: number | null;
  gtScoreDetails: {
    pool: number | null;
    transaction: number | null;
    creation: number | null;
    info: number | null;
    holders: number | null;
  } | null;
  /** null = revoked. Only meaningful when mintAuthorityKnown is true. */
  mintAuthority: string | null;
  mintAuthorityKnown: boolean;
  /** null = revoked. Only meaningful when freezeAuthorityKnown is true. */
  freezeAuthority: string | null;
  freezeAuthorityKnown: boolean;
  isHoneypot: boolean | null;
  holdersCount: number | null;
  /** Percent of supply held by the top-10 bucket; null when not populated. */
  top10SharePct: number | null;
  websites: string[];
  twitterHandle: string | null;
  telegramHandle: string | null;
}

export interface Trade {
  blockTimestamp: string | null;
  kind: "buy" | "sell" | string;
  fromAddress: string | null;
  volumeInUsd: number | null;
}

export interface EarlyBuyerStats {
  /** Distinct buyer wallets seen inside the early window (creation block / first minute). */
  distinctEarlyBuyers: number;
  /** Share (0-1) of early-window buy volume held by the top-3 early buyers — early-concentration (bundle) proxy. */
  top3EarlyBuyShare: number | null;
  earlyBuyVolumeUsd: number;
  tradesConsidered: number;
}

/** Result of one hard gate. pass is boolean; a gate that cannot verify its fact does not pass. */
export interface GateResult {
  gate: string; // "G1" .. "G10"
  name: string;
  pass: boolean;
  /** The measured value the verdict rests on (number | string | boolean | null). */
  value: number | string | boolean | null;
  /** Human-readable reason, stating the measured value and the threshold. */
  reason: string;
}

export interface ScoreComponent {
  component: string;
  points: number;
  maxPoints: number;
  detail: string;
}

export interface ScoreBreakdown {
  total: number; // 0-100 after clamping
  components: ScoreComponent[];
  /** Published variance warnings (e.g. bundled share). Warnings are shown, never hidden. */
  warnings: string[];
}

export type Decision = "alert" | "reject";

export interface Evaluation {
  id: string;
  evaluatedAt: string; // ISO
  network: "solana";
  pool: PoolSnapshot;
  token: TokenInfo | null;
  gates: GateResult[];
  gatesPassed: boolean;
  score: ScoreBreakdown | null; // computed only for gate survivors
  decision: Decision;
  alertThreshold: number;
  /** sha256 hashes of the raw source payloads this verdict was derived from. */
  sourceHashes: Record<string, string>;
  earlyBuyers: EarlyBuyerStats | null;
}

export interface RecheckSchedule {
  horizon: "+1h" | "+24h";
  dueAt: string; // ISO
  done: boolean;
}

export interface EvaluationRecord {
  kind: "evaluation";
  evaluation: Evaluation;
  /** Price/reserve recorded at decision time — the grading baseline (see GRADING.md). */
  baseline: { priceUsd: number | null; reserveInUsd: number | null };
  rechecks: RecheckSchedule[];
  /** True when this rejection was deterministically sampled for rug-caught re-checks. */
  rejectSampled: boolean;
}

export type Grade = "HIT" | "MISS" | "RUG-CAUGHT" | "FLAT";

export interface RecheckRecord {
  kind: "recheck";
  evaluationId: string;
  horizon: "+1h" | "+24h";
  checkedAt: string; // ISO
  priceUsd: number | null;
  reserveInUsd: number | null;
  /** Grade is assigned at +24h only; +1h re-checks are snapshots (grade = null). */
  grade: Grade | null;
}

export type LedgerRecord = EvaluationRecord | RecheckRecord;

export interface LedgerStats {
  evaluations: number;
  alerts: number;
  rejects: number;
  gradedAlerts: number;
  hits: number;
  misses: number;
  flats: number;
  /** Headline hit rate — null until n >= 30 graded alerts (see GRADING.md). */
  hitRate: number | null;
  sampledRejectsGraded: number;
  rugsCaught: number;
  /** Headline rugs-caught rate over the sampled rejects — null until n >= 30. */
  rugsCaughtRate: number | null;
}
