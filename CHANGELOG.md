# Changelog

## v1.0.0-hackathon-submission — 2026-12-12

Submission snapshot for the CoinGecko × Superteam "Long Tail" hackathon
(AI Agents track). Scoring formula, alert threshold (65) and grading
definitions are unchanged from GRADING.md / THRESHOLD-DECISION-2026-12-05.md.

- Audit-console stats page: live agent health panel, abstain funnel,
  full decision traces (MISS + sampled RUG-CAUGHT + FLAT), gate rationale
  table, rejected-pool sample grading under its own heading.
- Denominator discipline: ledger records vs unique pools vs re-check
  events kept separate; exclusive funnel; deterministic-sample definition
  printed beside the 35/53 figure; measurement cohort separated.
- Resilience test suite (89 tests total): missing field never safe,
  duplicate pool cannot manufacture alerts, re-checks append without
  mutating history, retry cannot duplicate a verdict, threshold fixed.
- README first screen, failure modes / provenance / freshness / bounds.
- CI: typecheck + tests on every push.

## Earlier (hackathon window, from 1 Dec 2026)

- 3 Dec: core engine — CoinGecko client, 10 hard gates, scoring, ledger.
- 4 Dec: survivor measurement runner (threshold evidence).
- 5 Dec: live loop, Telegram delivery, /why + /screen, stats page,
  threshold decision fixed at 65.
- 10 Dec: first and only alert issued; graded MISS at +24h, published.
