# The Accountable Scout

**Problem:** new Solana pools arrive faster than anyone can check them, and alert bots ask for trust without publishing outcomes.

**A Solana risk agent that grades itself in public.** Screen → Explain → Alert → Re-check → Grade. Every decision recorded, every alert graded, every miss visible.

[Live stats / audit console](https://forkproven.github.io/accountable-scout/) · [Telegram record](https://t.me/AccountableScout) · [Grading rules](GRADING.md) · [Run locally](#quickstart)

Snapshot (14 Dec 2026 04:34 UTC, refresh before quoting): 477 records · 400 unique pools evaluated · 1 alert graded MISS (n=1) · 51/74 sampled rejects met the liquidity-collapse rule (RUG-CAUGHT; deterministic sample, not accuracy). The only alert it has ever issued was graded **MISS** — published with the same prominence a HIT would get.

![Decision trace and grading ledger: the alert graded MISS and sampled-reject outcomes](docs/assets/grading-ledger.svg)

## Status

Live. A scheduled loop (systemd service, operator-restarted after host
restarts — not claimed as hands-off 24/7) samples Solana new pools,
appends every full evaluation as a new line in the ledger (append-only by
construction in code; not cryptographically immutable, which is why
verdicts are also posted publicly as they happen), posts alerts and
verdicts to the public Telegram channel, and re-checks alerts at +1h/+24h
plus a deterministic 20% sample of rejects at +24h. The alert threshold is
fixed at **≥ 65** on measured data
([THRESHOLD-DECISION-2026-12-05.md](THRESHOLD-DECISION-2026-12-05.md));
it is not loosened to manufacture alerts.

Snapshot from the live ledger at 14 Dec 2026 04:34 UTC (refresh before quoting;
separate from the 3–5 Dec measurement cohort below). Record units, kept
separate: **477 ledger records = 401 evaluation records (400 unique pool
IDs + 1 repeat evaluation of an already-counted pool, excluded from the
funnel) + 76 re-check events**.

Exclusive live-ledger funnel (deduplicated per unique pool, earliest
evaluation wins): 400 unique pools fully evaluated → 387 failed at least
one of the 10 gates; 13 passed all 10 gates and were scored → 1 scored
≥65 (alert issued, graded **MISS** at +24h) and 12 scored below 65.
Total rejected unique pools = 399 (387 + 12); funnel rows sum to 400.

Among 74 sampled rejects graded at +24h: **51 met the liquidity-collapse rule (RUG-CAUGHT, 68.9%)**, 23 FLAT. That share means exactly this: rejects enter the sample by a deterministic 20% stable-hash rule (sha256 of the evaluation id, fixed before outcomes are known); 51 of the 74 graded met the published
liquidity-collapse rule (reserve down ≥80% from baseline or below
$1,000) and 23 did not. It is not an accuracy figure, not proof of
developer intent to rug, and FLAT is not proof a rejection was correct.
Raw counts only for alerts — no headline hit rate below 30 graded
alerts, per GRADING.md.

Cohort note: the 3–5 Dec measurement window (1,462 pools seen, 1,444
killed by payload pre-gates, 18 fully evaluated) is a separate earlier
cohort used to set the threshold. It is not added to the cumulative
live ledger above; do not sum the two funnels.

### Audit cards (worked examples, one per grade)

- **MISS — AU79/SOL**, pool `2u3AirNGo3xggP941oWV9fzBXs2ba7PA5EzkwutT8451`:
  evaluated 2026-12-10T09:45:26Z, passed all 10 gates, score 65/100,
  baseline reserve $1,725,153.65 → +24h reserve $260,495.62 (checked
  2026-12-11T10:09:45Z, −84.9%). Rule: reserve down ≥80% = MISS.
- **RUG-CAUGHT — BUNKER/SOL**, pool `BoLBrsedqPpzo7S9HDUA4cigjfPJsHjeNZzZojgFHeQu`:
  evaluated 2026-12-09T04:45:51Z, failed G6+G7, baseline reserve
  $25,879.81 → +24h reserve ~$0.00 (checked 2026-12-10T04:45:54Z).
  Rule: reserve down ≥80% or below $1,000 = RUG-CAUGHT.
- **FLAT — QBTC/WBTC**, pool `F3FaKz4zxmQzcohtEx6JUVYkJrEV3Emv68pLtK4iNq52`:
  evaluated 2026-12-10T15:44:58Z, failed G7, baseline reserve
  $18,205.57 → +24h reserve $12,925.39 (checked 2026-12-11T15:45:35Z,
  −29.0%). Rule not met = FLAT (not proof the rejection was correct).

## Live agent health (snapshot)

| Field | Value |
|---|---|
| Mode / delivery | pro / LIVE |
| Last discovery cycle (fresh pools seen) | 120 |
| Last full evaluation recorded | 2026-12-14T04:32:11.081Z |
| Last Telegram delivery | 2026-12-14T02:31:20.448Z |
| Follow-ups pending / overdue | 17 / 0 |
| Retry / rate-limit | exponential backoff on 429/5xx, max 3 retries, Retry-After honoured |
| Tests | 89 passing (`npm test`), incl. resilience invariants |

The live [audit console](https://forkproven.github.io/accountable-scout/) regenerates this panel from the runtime logs at generation time; a field with no runtime evidence reads "unavailable", never an estimate.

## Failure modes, provenance, freshness, bounds

- **Missing data is never safe.** If a gate's fact cannot be verified (null gt_score, unknown authority, unknown LP lock), the gate does not pass. Unknowns abstain; they never alert.
- **Duplicates cannot manufacture alerts.** Pools are deduplicated by pool address before evaluation; re-checks are keyed by evaluation id + horizon, so a retried follow-up cannot post twice.
- **History is append-only in code.** A verdict is a new ledger line referencing the original evaluation; the original record is never rewritten. It is not cryptographically immutable — which is why verdicts are also posted to the public Telegram channel as they happen, timestamped by Telegram.
- **Provenance.** Every evaluation stores SHA-256 hashes of the CoinGecko pool, token-info and trades payloads it was derived from. Ledger file SHA-256 prefix at this snapshot: `8001e0162dde114c…` (the ledger grows as the agent runs; the stats page is regenerated from it, never hand-edited).
- **Freshness.** Stats and this snapshot are point-in-time. The agent keeps screening through the judging window, so counts will move; denominators and definitions do not.
- **Bounds.** One graded alert is evidence of integrity, not performance; no headline hit rate is published below 30 graded alerts. The 51/74 figure is the share of a deterministic 20% sample of *rejects* that later met the published liquidity-collapse rule — not accuracy, not proof of developer intent, and FLAT is not proof a rejection was correct. This is a risk-screening and evidence agent, not a buy-signal or trading product. Not financial advice.

## Demo-video note

The demo video shows a historical snapshot from 13 Dec 02:18 UTC (324 unique pools; 37/55 sampled rejects); the latest public ledger stats may differ. In the recorded Greencat run, G1 still shows the old fail-open PASS — current code fails closed as UNVERIFIED. RUG CAUGHT means the predefined liquidity-collapse rule was hit, not proof of malicious intent.

## Quickstart

Requires Node.js 20+ (developed on Node 24).

```bash
npm install
cp .env.example .env   # optionally add COINGECKO_API_KEY (Analyst plan)
npm test               # unit tests over recorded live payloads — no key needed
npm run demo           # screen the newest live Solana pool end-to-end
npm run screen -- <poolAddress>   # screen one pool
npm run stats          # regenerate data/stats.html from the raw logs
npm run live           # scheduled loop (dry-run unless --live + Telegram env)
```

Without a key, the client uses the **keyless public GeckoTerminal API**
(same data model, lower limits; Megafilter, Top Holders and some security
fields are unavailable, and gates that cannot verify their fact do not
pass). With `COINGECKO_API_KEY` set, the client switches to the CoinGecko
pro API and sends the key as a header only — never in a URL.

If your network routes through a proxy, run the live commands with
`NODE_USE_ENV_PROXY=1` so Node's fetch honours `HTTP(S)_PROXY`.

## How it screens

1. **Discovery** — new Solana pools sampled across the age window from
   the Analyst Megafilter feed (keyless `new_pools` feed otherwise),
   then payload pre-gates (age, liquidity, activity) before any
   enrichment calls are spent.
2. **Hard gates (kill)** — 10 binary safety facts: honeypot, mint/freeze
   authority revoked, GT Score floor, liquidity floor, ≥50% of LP
   locked/burned, top-10 holder concentration ≤50%, first-hour activity
   floor, 5-minute–6-hour age window, and a creator rug-history check
   (RugCheck enrichment, finalists only). A gate whose fact cannot be
   verified does not pass.
3. **Score (rank)** — a published 0–100 formula over gate survivors:
   liquidity depth, LP immobilisation quality, distribution health,
   real-demand quality (with a wash-trading discount), momentum,
   info/social completeness, plus two published modifiers — a
   creation-block distinct-buyer penalty and a bundled-share *variance
   warning* (shown on the alert, never a silent kill).
4. **Accountability** — every evaluation is appended as a new ledger line
   with its gate results, score breakdown and source-payload hashes;
   alerts are re-checked at +1h/+24h and graded HIT / MISS / FLAT by the
   definitions in [GRADING.md](GRADING.md); headline rates are published
   only at n ≥ 30 graded alerts.

## How CoinGecko API is used

- **Discovery**: `GET /onchain/pools/megafilter` (Analyst,
  `networks=solana`, `sort=pool_created_at_desc`) sampled across pages
  spanning the 5-minute–6-hour age window; the client also supports
  Megafilter `checks`/floors, and `GET
  /onchain/networks/solana/new_pools` is the keyless completeness feed.
- **Enrichment / security core**: `GET /onchain/networks/solana/tokens/{address}/info`
  — GT Score + sub-scores, mint/freeze authority, honeypot flag, holder
  distribution; `GET /onchain/networks/solana/pools/{address}` — reserve,
  `locked_liquidity_percentage`, price/volume/transaction windows;
  `GET .../pools/{address}/trades` — first-minute buyer analysis.
- **Re-checks**: `GET /onchain/networks/solana/pools/{address}` re-read
  at +1h/+24h; `base_token_price_usd` and `reserve_in_usd` are compared
  with the values recorded at decision time to assign HIT / MISS / FLAT /
  RUG-CAUGHT under GRADING.md. Every evaluation stores SHA-256 hashes of
  the pool, token-info and trades payloads it was derived from.
- **Budget discipline**: ~120 requests/minute self-imposed cap (Analyst
  ceiling 500), exponential backoff on 429, batched lookups — the full
  architecture runs at roughly a fifth of the Analyst monthly budget.
- One external enrichment is used for a single gate CoinGecko does not
  cover: creator rug history via the keyless RugCheck report API (G10,
  finalists only). CoinGecko data is the engine for discovery, gates
  G1–G9, scoring and all re-checks.

## How Solana is used

- The subject is Solana on-chain data end to end: new pools on Solana
  DEXes (pump.fun, Raydium, Meteora, …), Solana token mints, holder
  distribution and pool liquidity — screened, alerted and graded as a
  live Solana-native feed.
- Every alert carries the pool and token addresses (tap-to-copy) and a
  GeckoTerminal link so any reader can verify the call on-chain.
- The rug test is measured on Solana pool reserves: reserve down ≥80%
  from the recorded baseline, or below $1,000, at the +24h re-check.

## What was built during the hackathon (from 1 Dec 2026)

Everything in this repository was built inside the 1–15 Dec 2026
hackathon window; file evidence in-repo: GRADING.md and the core engine
(`src/client.ts`, `gates.ts`, `scoring.ts`, `screen.ts`, `ledger.ts`,
`rugcheck.ts`, `types.ts`, `index.ts`) date from 3 Dec; the measurement
runner (`scripts/survivor-measure.ts`) from 4 Dec; the live loop,
threshold decision, Telegram delivery, /why + /screen commands and stats
page (`scripts/live-scout.ts`, `scripts/stats-page.ts`, `src/commands.ts`,
`src/telegram.ts`, `src/format.ts`, THRESHOLD-DECISION-2026-12-05.md,
PHASE2-NOTES.md) from 5 Dec; stats definitions were tightened 12 Dec.
No pre-December codebase is reused; only the method lineage below is
carried over, reimplemented fresh.

## Prior work disclosure

The transparent-scoring and outcome-measurement *method* comes from the
author's earlier competition signal engines; it is reimplemented fresh
here — no code is shared with any other hackathon entry, and no other
entry's product is reused.

## Attribution

Data by CoinGecko API.
