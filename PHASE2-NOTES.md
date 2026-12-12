# Phase 2 Notes — Analyst key secured, first live-key verifications

Date: 4 Dec 2026 (session ~02:15–02:25 WIB). Follows ILMU.md §9 order.
The Analyst key is stored ONLY in `scout/.env` (chmod 600; `.env` is in
`.gitignore`), is read from the environment by `src/config.ts`, and is sent
only as the `x-cg-pro-api-key` header. Verified working with one
authenticated `GET /ping` → HTTP 200. Session API spend for all Phase 2
verification work: ≈45 calls (negligible against the 500k/month budget).

## 1. `locked_liquidity_percentage` — placement & coverage (gate G6)

Method: raw-payload inspection (absent vs present-null vs present-value are
three different facts), Pro API, fresh Solana pools.

| Source | n | Absent | Present-null | Non-null |
|---|---|---|---|---|
| `new_pools` list (pages 1–3) | 60 | 60 | 0 | 0 |
| Megafilter list | 20 | 20 | 0 | 0 |
| Single-pool `GET /onchain/networks/solana/pools/{address}` | 3 | 0 | 3 | 0 |
| Single-pool, live demo batch (ANSEMTRUE/SOL, ~3 min old) | 1 | 0 | 0 | 1 (100.0%) |

Findings:
- The field lives ONLY in the **single-pool** response, at
  `data.attributes.locked_liquidity_percentage`. List payloads
  (new_pools, Megafilter) do not carry the key at all — no lock-related key
  exists anywhere in list resources.
- On fresh pools the single-pool field is populated **intermittently**:
  combined single-pool sample n = 4 → 1 non-null (25%), 3 null. The one
  populated case was a launchpad pool whose LP is burned at creation
  (100.0%), so population appears to depend on the launch mechanism / DEX
  and on CoinGecko having computed the value yet.

**Verdict for G6:** the field is authoritative when present but coverage on
fresh pools is far too thin to be the gate's sole basis. G6 keeps its
current spec exactly: CoinGecko field when non-null → RugCheck
`lpLockedPct` cross-check when null → never a silent pass. No code change
required; the survivor-measurement runner (below) keeps accumulating
single-pool coverage data as a by-product.

## 2. Megafilter `checks` semantics (gates G1 / G4)

Method: three Megafilter queries (Solana, `sort=pool_created_at_desc`),
Token Info ground truth fetched per returned base token (deduped).

**`checks=no_honeypot`** — returned **0 pools** from the freshest cohort.
Token Info reported `is_honeypot = null` (unknown) for **16/16** sampled
fresh tokens across the other two result sets. With the default
`include_unknown_honeypot_tokens=false`, the check asserts "honeypot
status is known AND negative" — a condition brand-new Solana tokens
virtually never satisfy, because CoinGecko does not affirmatively know
their honeypot status yet.
→ **Do not push `no_honeypot` server-side for the fresh cohort** — it
starves discovery. G1 stays local (Token Info `is_honeypot != true`, with
the freeze-authority gate G3 covering the actual Solana sell-block
mechanism), as implemented.

**`checks=good_gt_score`** — clean separation:
- Baseline (no checks), freshest 8 pools: gt_score **1.0 – 21.8** (median 19.7).
- With `good_gt_score`, 8 pools: gt_score **75.1 – 88.6** (median 80.3);
  observed minimum 75.06 is consistent with a server-side floor at ~75
  (sample pins it to ≤ 75.1; exact threshold not directly observable).
- Side effect: pools passing the check are necessarily older/established
  (minutes-old pools score 1–22), which conflicts with the G9 fresh window.

**Verdict for G4:** the local floor of **40 remains a local proxy** and is
NOT interchangeable with `good_gt_score` (≈75 server-side). If discovery
ever pushes `good_gt_score` server-side it silently raises G4 to ~75 and
changes the survivor population — that would be a threshold change, not an
equivalent check. Keep G4 = 40 locally (the practitioner-converged floor,
ILMU.md S12); treat `good_gt_score` only as an optional stricter
discovery preset.

## 3. Live screening batch with the key

`npm run demo` ran in **pro mode** (5 requests): screened a real
~3-minute-old pool (ANSEMTRUE/SOL) end-to-end → REJECTED on G5, G7, G8,
G9, G10 with measured reasons (reserve $1,646 vs $10,000 floor; RugCheck
top-10 share 99.5%; 5 buys / 2 unique buyers; age 3.4 min; creator rug
history flagged). G6 passed on the CoinGecko field (100.0% locked).
**Ledger append confirmed:** `data/ledger.jsonl` went from 1 → 2
evaluations.
Cosmetic note: G1's reason string says "no Megafilter run (keyless mode)"
whenever the Megafilter context is null, including in pro mode — wording
only, no behavioural impact.

## 4. 24h gate-survivor measurement — RUNNING

- Script: `scripts/survivor-measure.ts` (Megafilter cohort every 15 min;
  payload-only pre-gates G9/G5/G8 at zero API cost; full G1–G10 evaluation
  only for pre-gate survivors; RugCheck only for G10 finalists).
- Launched detached (`nohup setsid`), worker **PID 22919**, mode pro,
  standard preset, planned duration 24h from 2026-12-03T19:22Z.
- Data: `data/survivor-measurement.jsonl` (run-start line recorded; first
  cycle screening normally). Log: `data/survivor-measure.log`.
- The alert threshold is deliberately NOT fixed by this measurement —
  each evaluation records `wouldAlertAt65` and `wouldAlertAt75` so the
  threshold decision (ILMU.md §9, final step) is made on the measured
  survivor rate.

## Probe scripts kept for re-use

- `scripts/phase2-probe.ts` — full Part A + Part B probe (~30 calls).
- `scripts/phase2-probe-locked.ts` — Part A only, compact output (7 calls).

## 5. Threshold decision + Phase 2 delivery build (5 Dec 2026)

- **Measurement window closed.** Final census from
  `data/survivor-measurement.jsonl`: 1,358 unique pools screened,
  1,342 pre-gate rejects, **16 full evaluations, 0 gate survivors,
  0 scores** — would-alert counts are 0 at both candidate thresholds.
  Post-fix (age-stratified) pre-gate kills: G5 in 96.5% of rejects,
  G8 in 89.4%, G9 in 23.0%. Full-eval gate failures: G7 16/16,
  G10 16/16 (all unverified — the runner's sole-blocker RugCheck
  pattern never triggered a fetch), G6 13/16 (largely unverified),
  G4 7/16.
- **Decision (THRESHOLD-DECISION-2026-12-05.md): threshold fixed at
  ≥ 65**, the pre-published standard preset. The data cannot
  discriminate 65 vs 75 (no pool reached scoring); the binding
  constraints are the pre-gates and G7, not the score bar. No gate,
  floor, or grading definition changed. A decomposition probe
  (`scripts/threshold-probe.ts`) re-measures the evaluated cohort
  with RugCheck fetched unconditionally so G6/G7/G10 failures are
  split into measured vs unverified. Probe launched detached 5 Dec
  ~03:06Z (48-round retry runway); the egress outage open since
  02:36Z meant no probe evaluation had completed when the decision
  was written — results land in `data/threshold-probe-2026-12-05.jsonl`
  whenever a clean window opens.
- **Phase 2 delivery built**: `src/telegram.ts` (Bot API client;
  token never logged), Telegram alert/verdict formatters in
  `src/format.ts`, `scripts/live-scout.ts` (unattended loop: due
  re-checks first, then discovery + production evaluation with
  RugCheck for every finalist; sends only with `--live` + token +
  chat id, otherwise dry-run), `scripts/telegram-verify.ts` (getMe
  check). Config gained `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`.
  Test suite: 58/58 (6 new Telegram tests).
- **Open items**: `TELEGRAM_CHAT_ID` is not yet set — the public
  channel still has to be created and the bot added as admin. The
  owed `getMe` verification was attempted 5 Dec ~03:00Z but the
  network window was closed (request timed out); re-run
  `npm run telegram-verify` in a clean window. Stats page and
  `/why` + `/screen` handlers remain to be built.
