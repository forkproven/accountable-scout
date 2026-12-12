# Test fixtures

All payloads in this folder are **real recordings** from the keyless public
GeckoTerminal API (`https://api.geckoterminal.com/api/v2`), fetched
2026-12-03 ~18:49–18:51 UTC, unmodified:

| File | Endpoint |
|---|---|
| `new_pools.json` | `GET /networks/solana/new_pools?page=1&include=base_token,quote_token,dex` |
| `pool-rescue.json` | `GET /networks/solana/pools/HxFPAxkomNcrKyVfKcj7JYCERaR2tuaoVzSBt9CDykJf?include=base_token,quote_token,dex` |
| `tokeninfo-rescue.json` | `GET /networks/solana/tokens/DYbER338wbh5cyeiGTKfK23dqiTrDPaaSTsQ6GBPh8Hc/info` |
| `trades-rescue.json` | `GET /networks/solana/pools/HxFPAxkomNcrKyVfKcj7JYCERaR2tuaoVzSBt9CDykJf/trades` |
| `pool-funny.json` | `GET /networks/solana/pools/EErzDef7zb3W5pdqb7xSYdVQi2KphnpFuRdPAeikPV1a?include=base_token,quote_token,dex` |
| `tokeninfo-funny.json` | `GET /networks/solana/tokens/6nptgLNKdDdAfkyrij8fWM9WvteLtXqpf7UK3D3HfBGF/info` |
| `trending.json` | `GET /networks/solana/trending_pools?page=1` |

Unit tests also construct additional payloads in code for gate branches the
live recordings do not exercise (e.g. a live mint authority, a honeypot
flag); those are built strictly from the documented response shapes in
ILMU.md §1.3 and are marked synthetic at the point of construction.
