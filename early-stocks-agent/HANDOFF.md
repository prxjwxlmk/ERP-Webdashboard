# HANDOFF — Milestone 1: Data + Screen (No LLM)

## What Changed
Created `early-stocks-agent/` inside `e:\MotorStock` (leaving all existing MotorStock ERP files untouched):
- `pyproject.toml`, `.gitignore`, `.env.example`, and Python 3.14.3 `.venv`.
- `config/screening.yaml`: Market-cap band (`50.0`–`5000.0` INR Cr), liquidity floors, optional fundamental bounds, tracked `data_gaps` fields, and network cache/rate-limit/timeout settings.
- `config/themes.yaml`: Initial 6 technology themes (`semiconductors_electronics`, `defense_aerospace_tech`, `ai_cloud_saas`, `ev_clean_energy_tech`, `industrial_automation_robotics`, `spacetech_telecom`).
- `src/early_stocks/models.py`: Typed dataclasses (`EquityTicker`, `StockSnapshot`, `ScreenDecision`) and `DataShapeError`. Missing fields are always stored as `None` (`null` in JSON) and listed in `data_gaps`.
- `src/early_stocks/config.py`: Strict YAML loader/validator (`ConfigError` on missing/invalid shapes).
- `src/early_stocks/cache.py`: File-based JSON cache under `data/cache/` with TTL expiration, per-host `RateLimiter`, and `fetch_text_cached` with timeouts and retries.
- `src/early_stocks/sources/nse_universe.py`: Strict parser and cached loader for NSE `EQUITY_L.csv`.
- `src/early_stocks/sources/yfinance_source.py`: Cached `yfinance` adapter converting raw `info` into `StockSnapshot` with `source_url`, `fetched_at`, and `data_gaps`.
- `src/early_stocks/screen.py`: Pure screening functions (`evaluate_snapshot`, `screen_snapshots`, `match_themes_deterministic`).
- `src/early_stocks/cli.py`: CLI entrypoint (`early_stocks.cli`) writing JSON reports to `data/output/`.
- `tests/`: 16 offline unit tests covering every module (`test_config.py`, `test_cache.py`, `test_nse_universe.py`, `test_yfinance_source.py`, `test_screen.py`, `test_cli.py`).

## How to Run
From `e:\MotorStock\early-stocks-agent`:
```powershell
# Run offline unit tests
.\.venv\Scripts\pytest.exe tests -v

# Run a live screen on specific NSE symbols
.\.venv\Scripts\python.exe -m early_stocks.cli --project-dir . --symbols KAYNES DATAPATTNS

# Or screen the first N symbols from the NSE universe
.\.venv\Scripts\python.exe -m early_stocks.cli --project-dir . --limit 25
```

## Test Results
Ran `.\.venv\Scripts\pytest.exe tests -v` (100% offline, mocked network/yfinance):
- **16 passed in 23.64s** (`test_cache.py`: 4, `test_cli.py`: 1, `test_config.py`: 4, `test_nse_universe.py`: 2, `test_screen.py`: 2, `test_yfinance_source.py`: 3).

## Assumptions
- Python 3.14.3 is used in `.venv` (satisfies `>=3.11`).
- NSE `EQUITY_L.csv` is the primary universe source for Milestone 1 (`EQ`, `BE`, `SM`, `ST` series), mapped to Yahoo Finance `.NS` symbols.
- `yfinance` `debtToEquity` is compared as-reported; `returnOnEquity` and `revenueGrowth` are converted from decimals to percentages.

## Known Gaps
- BSE-only listings (`.BO`) are not yet ingested in `sources/`; only NSE `EQUITY_L.csv` is wired in Milestone 1.
- Live network fetch against `archives.nseindia.com` and Yahoo Finance was not executed during Milestone 1 tests (tests are strictly offline per project rules).
- No news/filings ingest (Milestone 2) or LLM analysis (Milestone 3) yet.

## Open Questions
1. Should Milestone 2 prioritize BSE/NSE corporate announcements RSS/APIs, or specific financial news feeds?
2. Would you like BSE-only small/micro-cap equities added alongside NSE in Milestone 2?
3. Are the default `config/screening.yaml` bounds (`50`–`5000` INR Cr, `min_avg_daily_volume: 10000`) tuned to your target universe?
