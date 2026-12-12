/**
 * RugCheck enrichment client (gate G10 + cross-checks for G6/G7).
 * Keyless public report API: GET https://api.rugcheck.xyz/v1/tokens/{mint}/report
 * Only the fields the Scout consumes are normalised; everything is nullable
 * because coverage varies per token.
 */

export interface RugCheckCreatorToken {
  mint: string;
  rugged: boolean | null;
}

export interface RugCheckRisk {
  name: string;
  description: string;
  level: string | null;
}

export interface RugCheckReport {
  mint: string;
  creator: string | null;
  lpLockedPct: number | null;
  /** Sum of the top-10 individual holder percentages, when the holder list is present. */
  top10SharePct: number | null;
  creatorTokens: RugCheckCreatorToken[];
  risks: RugCheckRisk[];
}

const BASE = "https://api.rugcheck.xyz/v1";

export function normalizeRugCheckReport(raw: any): RugCheckReport | null {
  if (!raw || typeof raw !== "object" || typeof raw.mint !== "string") return null;
  const topHolders: any[] = Array.isArray(raw.topHolders) ? raw.topHolders : [];
  const top10 = topHolders.slice(0, 10);
  const top10SharePct =
    top10.length > 0 && top10.every((h) => typeof h?.pct === "number")
      ? top10.reduce((s, h) => s + h.pct, 0)
      : null;
  return {
    mint: raw.mint,
    creator: typeof raw.creator === "string" ? raw.creator : null,
    lpLockedPct: typeof raw.lpLockedPct === "number" ? raw.lpLockedPct : null,
    top10SharePct,
    creatorTokens: Array.isArray(raw.creatorTokens)
      ? raw.creatorTokens
          .filter((t: any) => typeof t?.mint === "string")
          .map((t: any) => ({ mint: t.mint, rugged: typeof t.rugged === "boolean" ? t.rugged : null }))
      : [],
    risks: Array.isArray(raw.risks)
      ? raw.risks
          .filter((r: any) => typeof r?.name === "string")
          .map((r: any) => ({
            name: r.name,
            description: typeof r.description === "string" ? r.description : "",
            level: typeof r.level === "string" ? r.level : null,
          }))
      : [],
  };
}

export class RugCheckClient {
  constructor(private fetchFn: typeof fetch = fetch) {}

  /** Returns null when the report is unavailable (network error, 404, bad shape). */
  async getReport(mint: string): Promise<RugCheckReport | null> {
    try {
      const res = await this.fetchFn(`${BASE}/tokens/${mint}/report`, {
        headers: { accept: "application/json" },
      });
      if (!res.ok) return null;
      return normalizeRugCheckReport(await res.json());
    } catch {
      return null;
    }
  }
}
