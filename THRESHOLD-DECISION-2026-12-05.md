# Threshold Decision — 5 Dec 2026

**Decision: the alert threshold is fixed at score ≥ 65** (the standard
preset, exactly as pre-published in ILMU.md §3 and shipped as the config
default since day one). The candidate ≥ 75 is **not** adopted: the
measurement produced no evidence that could discriminate 65 from 75, and
raising the bar without evidence would be tuning by vibes — the failure
mode this project's published-rules discipline exists to prevent. This
entry is the dated decision log the plan calls for (SELLING-PACK.md
checklist C2; ILMU.md §9 final step). It changes no gate, no floor, and
no grading definition; GRADING.md is untouched, and nothing is
retro-applied to any recorded evaluation.

## What was measured

Source: `data/survivor-measurement.jsonl`, 3 Dec 19:22Z → 5 Dec 02:52Z,
mode pro, standard preset ($10,000 liquidity floor), 15-minute cycles.
(The runner continues collecting census rows after this decision; every
figure below is from the stated window, recomputed from the file.)
The window was fragmented by runner restarts (6 run-starts, 24 completed
cycles, 7 cycle errors — 5 in the 4 Dec 08:38–09:47Z egress outage, 2 on
5 Dec). Every figure below is recomputed from that file.

| Funnel stage | Count | Share |
|---|---|---|
| Unique pools screened | 1,358 | 100% |
| Rejected at payload pre-gates (G9/G5/G8, zero API cost) | 1,342 | 98.8% |
| Full G1–G10 evaluations completed | 16 | 1.2% |
| Gate survivors (all 10 gates passed) | **0** | 0% |
| Scores computed | 0 | — |
| Would alert at ≥ 65 | **0** | — |
| Would alert at ≥ 75 | **0** | — |

### The two eras inside the window

- **Instant-reject census (300 pools, pre-fix sampling).** Early cycles
  sampled only Megafilter page 1 — pools aged 0.13–2.9 minutes, all
  killed by G9 before any other judgement. Valid as a census of the
  firehose's first minutes; not a survivor measurement (methodology note
  recorded in the data file itself, 4 Dec 16:03Z).
- **Survivor measurement (1,058 pools, age-stratified sampling).**
  Pages targeted at pool ages 15/45/90/180/300 min. 1,042 pre-gate
  rejects (98.5%), 16 full evaluations (1.5%).

### Pre-gate kill pattern (post-fix era, 1,042 rejects)

| Failed pre-gates | Count | Share of rejects |
|---|---|---|
| G5 + G8 | 710 | 68.1% |
| G9 + G5 + G8 | 196 | 18.8% |
| G5 only | 76 | 7.3% |
| G9 + G5 | 23 | 2.2% |
| G8 only | 16 | 1.5% |
| G9 only | 11 | 1.1% |
| G9 + G8 | 10 | 1.0% |

Per gate: G5 (reserve < $10,000) appears in 96.5% of post-fix rejects,
G8 (first-hour activity below 30 buys / 15 buyers) in 89.4%, G9 (age
outside 5 min–6 h) in 23.0%. The firehose is, overwhelmingly, pools with
almost no liquidity and almost no real buying — the Tier 1 selectivity
story, measured.

### Full-evaluation gate failures (16 evaluations)

| Gate | Failures | Note |
|---|---|---|
| G7 concentration (top-10 > 50%) | 16/16 | |
| G10 creator rug history | 16/16 | **all unverified** — see below |
| G6 LP immobilised | 13/16 | largely unverified — see below |
| G4 GT Score floor (40) | 7/16 | |
| G2 mint authority | 1/16 | |
| G3 freeze authority | 1/16 | |
| G5 liquidity floor | 1/16 | reserve fell between pre-gate and full fetch |

## Why the threshold question is not the binding one

The score threshold only ranks pools that have already passed all ten
gates. **Zero pools reached scoring**, so the survivor rates at 65 and
75 are identically zero and the data cannot prefer one over the other.
What the measurement actually decides is where the funnel binds:

1. **The pre-gates bind first** (98.5% of the age-stratified cohort) —
   on measured payload facts (reserve, activity, age), dominated by G5.
2. **G7 binds second**: every fully evaluated pool failed the
   concentration ceiling. Fresh-pool supply is held by very few wallets;
   that is a measured property of this cohort, consistent with the one
   live demo evaluation on 4 Dec (top-10 share 99.5%).
3. **G10 and most of G6 never got measured in the runner at all.** The
   measurement runner fetched RugCheck only when G10 was the *sole*
   blocker; it never was, so in all 16 evaluations G10's line is
   "report unavailable → does not pass", and G6's CoinGecko
   locked-liquidity field — populated on only ~1 in 4 fresh pools in
   the 4 Dec probe (PHASE2-NOTES.md §1) — had no cross-check to fall
   back on. Those failures are the spec's fail-closed rule operating on
   missing data, **not** findings that 16 creators had rug histories or
   that 13 pools had unlocked LP. Any write-up that presented them as
   measured failures would be fabricating precision.

### Decomposition probe — status at decision time

A dedicated probe (`scripts/threshold-probe.ts`) was built to convert
the G6/G7/G10 decomposition from code-level inference into measured
numbers: same sampling and pre-gates as the runner, each survivor
evaluated twice (runner-equivalent vs RugCheck-fetched), full gate
values logged to `data/threshold-probe-2026-12-05.jsonl`. It was
launched 5 Dec and is running detached with a long retry runway, but
the shared egress has been down continuously since 02:36Z and **no
probe evaluation had completed when this decision was written** — the
same outage that failed the measurement runner's last two cycles and
the Telegram `getMe` attempt. The decomposition above therefore rests
on the gate code's semantics (read directly) plus the 4 Dec field
probe, and is stated with that provenance. When the probe lands its
evaluations, its measured-vs-unverified split goes into the
submission's Tier 1 notes; the threshold decision does not depend on
it, because the threshold binds only above the gates.

## Consequences adopted for Phase 2 (prospective, documented here)

1. **Threshold = 65, standard preset, unchanged.** `.env` already
   resolves to it (`SCOUT_PRESET=standard`, `SCOUT_ALERT_THRESHOLD`
   unset → default 65). No code change.
2. **The live path verifies G6/G7/G10 with data, not defaults.** The
   production screen path (`src/index.ts`) already fetches RugCheck for
   every screened pool; the new live loop (`scripts/live-scout.ts`,
   built 5 Dec) does the same for every pre-gate survivor. The
   measurement runner's sole-blocker pattern is retired as a
   measurement method: any future survivor measurement must fetch
   RugCheck for all pre-gate survivors, or its G6/G10 lines are
   unverified by construction.
3. **No gate, floor, or definition is loosened.** The honest response
   to a 0/16 survivor count is to report it (Tier 1) and let the live
   ledger accumulate the real rate — not to widen the gates until
   alerts appear. If a future, dated decision changes a gate, it will
   be logged the same way this one is.
4. **Alert-volume expectation for 8–14 Dec, set from this funnel:**
   post-fix full-evaluation rate ≈ 1.5/hour of runtime; survivor rate
   0/16 (95% upper bound ≈ 19% by the rule of three, before the
   probe's with-RugCheck correction). Planning assumption: alerts will
   be **few**; the submission is built on Tier 1 (selectivity census)
   + Tier 2 (raw counts), and n ≥ 30 *graded* alerts by 14 Dec is not
   expected — as SELLING-PACK.md already anticipated. Headline rates
   stay withheld until GRADING.md's n ≥ 30 rule is met, whenever that
   is.

## Grading feasibility (+1h / +24h)

The grading loop is not the constraint; alert volume is.

- **Cost**: one Pool Data call per re-check. Alerts schedule 2
  (+1h, +24h); sampled rejects (deterministic 20%) schedule 1 (+24h).
  Even a hypothetical 10 alerts/day plus the live ledger's reject
  sample is tens of calls/day — noise against the Analyst budget
  (~500k credits/month; the whole architecture runs at ~20%).
- **Machinery**: built and unit-tested in Phase 1 (`Ledger.dueRechecks`,
  `buildRecheckRecord`, GRADING.md definitions) and wired into the
  Phase 2 live loop, which processes due re-checks *before* discovery
  each cycle and posts verdicts to the same channel as alerts.
- **Cohort scoping (stated plainly)**: the rugs-caught sample is drawn
  from ledger evaluations — in the live era, the pools the loop fully
  evaluates (~1.5/hour), not from the 1,342 payload-only pre-gate
  rejects, which live in the measurement file as a census and are not
  re-checked. The 20% sample and its denominator are reported exactly
  as GRADING.md specifies.

## What remains before the 14 Dec submit

- [ ] Public Telegram channel created, bot added as admin,
      `TELEGRAM_CHAT_ID` set in `.env` (bot token verified working the
      moment a clean network window allows the owed `getMe` check —
      `npm run telegram-verify`).
- [ ] Live loop started (dry-run first, then `--live`) so alerts and
      verdicts accumulate from ~8 Dec per plan.
- [ ] Stats page (Tier 2 counts from `Ledger.stats()`) — not yet built.
- [ ] `/why` and `/screen` bot commands — not yet built (the screening
      and re-derivation logic exists in `src/`; the bot command
      handlers do not).
- [ ] Demo video 13 Dec; submission 14 Dec (SELLING-PACK.md checklist).

## Artefacts

- Measurement data: `data/survivor-measurement.jsonl` (1,396 lines).
- Decomposition probe: `scripts/threshold-probe.ts`,
  data in `data/threshold-probe-2026-12-05.jsonl`.
- Phase 2 delivery built with this decision: `src/telegram.ts`,
  Telegram formatters in `src/format.ts`, `scripts/live-scout.ts`,
  `scripts/telegram-verify.ts`, tests in `test/telegram.test.ts`
  (suite now 58/58).
