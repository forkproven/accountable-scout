# The Accountable Scout

A Solana new-pool screening agent that screens the firehose with published
hard safety gates and a published scoring formula, posts the survivors as
reasoned alerts — and then **grades its own alerts in public**: every alert
is re-checked at +1h and +24h against grading definitions that were
published before the first alert existed ([GRADING.md](GRADING.md)), and a
deterministic sample of the pools it *rejected* is re-checked too, so the
rugs-caught number is measured, not assumed.

The scout that shows its work and its score.

Built for the **CoinGecko × Superteam "Long Tail" hackathon**, AI Agents
track. Submission deadline 15 Dec 2026; the agent stays live through the
judging window.

- Live public record: [Telegram channel](https://t.me/AccountableScout)
- Grading definitions, published before the first alert: [GRADING.md](GRADING.md)
- Public stats page: regenerated from the raw logs with `npm run stats`
  (`data/stats.html`); screenshots below are from the 12 Dec 2026 refresh.

![Public stats page: screening funnel and gate failures](docs/assets/stats-page.svg)

![Grading ledger: the alert graded MISS and sampled-reject outcomes](docs/assets/grading-ledger.svg)

## Status

Live. The unattended loop screens Solana new pools, appends every full
evaluation to the append-only ledger, posts alerts and verdicts to the
public Telegram channel, and re-checks alerts at +1h/+24h plus a
deterministic 20% sample of rejects at +24h. The alert threshold is
fixed at **≥ 65** on measured data
([THRESHOLD-DECISION-2026-12-05.md](THRESHOLD-DECISION-2026-12-05.md));
it is not loosened to manufacture alerts.

Snapshot from the ledger at 12 Dec 2026 15:55 UTC (refresh before
quoting): 286 pools fully evaluated, 285 rejected, 9 passed all 10
gates and were scored, 1 alert issued and graded **MISS** at +24h.
Among 53 sampled rejects graded at +24h: **35 RUG-CAUGHT**, 18 FLAT.
Raw counts only for alerts — no headline hit rate below 30 graded
alerts, per GRADING.md.

## Quickstart

Requires Node.js 20+ (developed on Node 24).

```bash
npm install
cp .env.example .env   # optionally add COINGECKO_API_KEY (Analyst plan)
npm test               # unit tests over recorded live payloads — no key needed
npm run demo           # screen the newest live Solana pool end-to-end
npm run screen -- <poolAddress>   # screen one pool
npm run stats          # regenerate data/stats.html from the raw logs
npm run live           # unattended loop (dry-run unless --live + Telegram env)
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
   the Analyst Megafilter feed (keyless `new_pools` firehose otherwise),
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
4. **Accountability** — every evaluation lands in the append-only ledger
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

## Prior work disclosure

The transparent-scoring and outcome-measurement *method* comes from the
author's earlier competition signal engines; it is reimplemented fresh
here — no code is shared with any other hackathon entry, and no other
entry's product is reused.

## Attribution

Data by CoinGecko API.
