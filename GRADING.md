# How The Accountable Scout Grades Itself

This document is published **before the first alert exists**. The definitions
below are fixed in advance, so the track record can never be re-defined after
the fact to look better. Any future change to these definitions will be a
dated entry in a changelog in this repository and will apply **prospectively
only** — alerts already graded keep the definitions they were graded under.

The Scout screens new Solana pools through published hard gates and a
published scoring formula, posts the pools that pass as alerts, and then
re-checks **every** alert at fixed horizons. It also re-checks a sample of
the pools it rejected, so "we were right to say no" is measured, not assumed.

## Measurement rules

- **Alert-time values**: the base-token price in USD (`base_token_price_usd`)
  and the pool reserve in USD (`reserve_in_usd`) recorded in the alert record
  at the moment the alert is issued. All outcome math uses these recorded
  values — never a back-filled or "best available" price.
- **Re-check values**: the same two fields, fetched again at the re-check
  horizon for the same pool address.
- **Horizons**: every alert is re-checked at **+1 hour** (snapshot) and
  **+24 hours** (graded). Grades are assigned at the +24h horizon.
- **Rug test** (used by MISS and RUG-CAUGHT): a pool counts as rugged when,
  at the re-check, its reserve has fallen **≥ 80%** from the recorded value
  **or** its reserve is **< $1,000**.

## Outcome definitions (alerted pools)

- **HIT** — at +24h the pool still has reserve ≥ 50% of the alert-time
  reserve **and** price ≥ the alert-time price.
- **MISS** — an alerted pool that passes the rug test within 24h of the
  alert (reserve −80% or < $1,000).
- **FLAT / OTHER** — everything else: alive but down, alive but illiquid,
  sideways, delisted-but-not-rugged, data unavailable. FLAT outcomes are
  published as their own bucket. They are **never** removed from the
  denominator and never quietly reclassified.

## Outcome definitions (rejected pools)

- **RUG-CAUGHT** — a gate-rejected pool that passes the rug test within 24h
  of being screened. Rejected pools are re-checked on a **fixed 20%
  deterministic sample** (every rejection is assigned to the sample by a
  stable hash of its evaluation id, so the sample cannot be cherry-picked),
  and the rugs-caught rate is reported **only over that sample**, with the
  sample size stated next to it.

## Reporting rules

- **No headline rates below n = 30.** A hit rate, miss rate, or rugs-caught
  rate is published as a headline figure only once at least **30 graded
  alerts** (or 30 sampled graded rejections, for the rugs-caught rate) exist
  in the window. Below that, we publish raw counts only ("7 alerts graded:
  4 HIT, 1 MISS, 2 FLAT") — never a percentage dressed up as a track record.
- **Counts are always complete.** Every alert ever issued appears in the
  ledger: graded, pending, or FLAT. Nothing is deleted.
- **Every verdict is re-derivable.** Each evaluation record stores the gate
  results, the measured values behind them, the score breakdown, and a hash
  of the source API payloads it was derived from. The `/why` command
  re-derives any verdict live from the same published rules.

## What a grade is not

A HIT means the pool survived 24 hours with its liquidity and price intact
by the rules above. It is **not** investment advice, not a promise about any
later horizon, and not an endorsement of the token. The Scout shows its work
and its score — the decision is always the reader's.

Data by CoinGecko API.
