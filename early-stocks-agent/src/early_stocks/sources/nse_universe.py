"""NSE equity universe loader with strict CSV schema validation."""

from __future__ import annotations

import csv
import io
import logging
from typing import Iterable

from early_stocks.cache import DiskCache, RateLimiter, fetch_text_cached
from early_stocks.config import ScreeningConfig
from early_stocks.models import DataShapeError, EquityTicker

logger = logging.getLogger(__name__)

_REQUIRED_COLUMNS = {"SYMBOL", "NAME OF COMPANY", "SERIES"}
_ALLOWED_SERIES = {"EQ", "BE", "SM", "ST"}


def parse_nse_equity_csv(
    csv_text: str,
    source_url: str,
    fetched_at: str,
    exchange_suffix: str = ".NS",
    allowed_series: Iterable[str] = _ALLOWED_SERIES,
) -> list[EquityTicker]:
    """Parse NSE EQUITY_L.csv text into EquityTicker records.

    Fails loudly with DataShapeError if required CSV headers are missing or empty.
    """
    reader = csv.DictReader(io.StringIO(csv_text))
    if reader.fieldnames is None:
        raise DataShapeError("NSE equity CSV is empty or missing header row")

    normalized_headers = {h.strip().upper(): h for h in reader.fieldnames if h is not None}
    missing = _REQUIRED_COLUMNS - set(normalized_headers.keys())
    if missing:
        raise DataShapeError(f"NSE equity CSV missing required columns: {sorted(missing)}")

    sym_col = normalized_headers["SYMBOL"]
    name_col = normalized_headers["NAME OF COMPANY"]
    series_col = normalized_headers["SERIES"]
    isin_col = normalized_headers.get("ISIN NUMBER")

    allowed = {s.upper() for s in allowed_series}
    tickers: list[EquityTicker] = []

    for row_idx, row in enumerate(reader, start=2):
        symbol = (row.get(sym_col) or "").strip()
        company_name = (row.get(name_col) or "").strip()
        series = (row.get(series_col) or "").strip().upper() or None
        isin = (row.get(isin_col) or "").strip() if isin_col else None
        if isin == "":
            isin = None

        if not symbol or not company_name:
            raise DataShapeError(f"NSE equity CSV row {row_idx} missing symbol or company name")

        if series is not None and series not in allowed:
            continue

        tickers.append(
            EquityTicker(
                symbol=symbol,
                company_name=company_name,
                exchange="NSE",
                yahoo_symbol=f"{symbol}{exchange_suffix}",
                series=series,
                isin=isin,
                source_url=source_url,
                fetched_at=fetched_at,
            )
        )

    if not tickers:
        raise DataShapeError("NSE equity CSV yielded zero eligible tickers")

    logger.info("Parsed %d eligible NSE equity tickers", len(tickers))
    return tickers


def load_nse_universe(
    config: ScreeningConfig,
    cache: DiskCache,
    rate_limiter: RateLimiter,
) -> list[EquityTicker]:
    """Fetch (or read from cache) and parse the NSE equity universe."""
    entry = fetch_text_cached(
        url=config.universe.nse_equity_list_url,
        cache=cache,
        rate_limiter=rate_limiter,
        ttl_seconds=config.network.universe_cache_ttl_seconds,
        timeout_seconds=config.network.request_timeout_seconds,
        max_retries=config.network.max_retries,
    )
    return parse_nse_equity_csv(
        csv_text=entry.payload,
        source_url=entry.source_url,
        fetched_at=entry.fetched_at,
        exchange_suffix=config.universe.default_exchange_suffix,
    )
