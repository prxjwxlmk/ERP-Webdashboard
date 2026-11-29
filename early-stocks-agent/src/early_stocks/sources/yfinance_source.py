"""Yahoo Finance (yfinance) stock snapshot adapter with caching and strict null handling."""

from __future__ import annotations

import logging
from typing import Any, Callable

import yfinance as yf

from early_stocks.cache import DiskCache, RateLimiter
from early_stocks.config import ScreeningConfig
from early_stocks.models import DataShapeError, EquityTicker, StockSnapshot

logger = logging.getLogger(__name__)

_YAHOO_QUOTE_URL_TEMPLATE = "https://finance.yahoo.com/quote/{yahoo_symbol}"


def _as_optional_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    return None


def _as_optional_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val)
    return None


def _as_optional_str(val: Any) -> str | None:
    if not isinstance(val, str):
        return None
    cleaned = val.strip()
    return cleaned if cleaned else None


def build_snapshot_from_info(
    ticker: EquityTicker,
    info: dict[str, Any],
    source_url: str,
    fetched_at: str,
    tracked_fields: tuple[str, ...],
) -> StockSnapshot:
    """Convert raw yfinance `info` dict into a StockSnapshot.

    Any missing numeric or categorical field is stored as None and recorded
    in `data_gaps`. Never estimates or backfills missing numbers.
    """
    if not isinstance(info, dict):
        raise DataShapeError(f"Expected dict info for {ticker.yahoo_symbol}, got {type(info).__name__}")

    market_cap_raw = _as_optional_float(info.get("marketCap"))
    market_cap_inr_cr = (market_cap_raw / 1e7) if market_cap_raw is not None else None

    current_price = _as_optional_float(
        info.get("currentPrice") if info.get("currentPrice") is not None else info.get("regularMarketPrice")
    )
    avg_volume = _as_optional_int(
        info.get("averageVolume") if info.get("averageVolume") is not None else info.get("averageDailyVolume10Day")
    )

    if current_price is not None and avg_volume is not None:
        avg_turnover_lakhs: float | None = (current_price * avg_volume) / 1e5
    else:
        avg_turnover_lakhs = None

    pe_ratio = _as_optional_float(info.get("trailingPE"))
    debt_to_equity = _as_optional_float(info.get("debtToEquity"))

    roe_raw = _as_optional_float(info.get("returnOnEquity"))
    roe_pct = (roe_raw * 100.0) if roe_raw is not None else None

    rev_growth_raw = _as_optional_float(info.get("revenueGrowth"))
    revenue_growth_yoy_pct = (rev_growth_raw * 100.0) if rev_growth_raw is not None else None

    sector = _as_optional_str(info.get("sector"))
    industry = _as_optional_str(info.get("industry"))
    business_summary = _as_optional_str(info.get("longBusinessSummary"))

    field_values: dict[str, Any] = {
        "market_cap_inr_cr": market_cap_inr_cr,
        "current_price_inr": current_price,
        "avg_daily_volume": avg_volume,
        "avg_daily_turnover_inr_lakhs": avg_turnover_lakhs,
        "pe_ratio": pe_ratio,
        "debt_to_equity": debt_to_equity,
        "roe_pct": roe_pct,
        "revenue_growth_yoy_pct": revenue_growth_yoy_pct,
        "sector": sector,
        "industry": industry,
    }
    gaps = tuple(field for field in tracked_fields if field_values.get(field) is None)

    return StockSnapshot(
        symbol=ticker.symbol,
        yahoo_symbol=ticker.yahoo_symbol,
        company_name=ticker.company_name,
        exchange=ticker.exchange,
        market_cap_inr_cr=market_cap_inr_cr,
        current_price_inr=current_price,
        avg_daily_volume=avg_volume,
        avg_daily_turnover_inr_lakhs=avg_turnover_lakhs,
        pe_ratio=pe_ratio,
        debt_to_equity=debt_to_equity,
        roe_pct=roe_pct,
        revenue_growth_yoy_pct=revenue_growth_yoy_pct,
        sector=sector,
        industry=industry,
        business_summary=business_summary,
        source_url=source_url,
        fetched_at=fetched_at,
        data_gaps=gaps,
    )


def _default_yf_info_fetcher(yahoo_symbol: str) -> dict[str, Any]:
    ticker_obj = yf.Ticker(yahoo_symbol)
    info = ticker_obj.info
    if not isinstance(info, dict):
        raise DataShapeError(f"yfinance returned non-dict info for {yahoo_symbol}: {type(info).__name__}")
    return info


def fetch_stock_snapshot(
    ticker: EquityTicker,
    config: ScreeningConfig,
    cache: DiskCache,
    rate_limiter: RateLimiter,
    info_fetcher: Callable[[str], dict[str, Any]] = _default_yf_info_fetcher,
) -> StockSnapshot:
    """Fetch (or read from cache) a StockSnapshot for an EquityTicker."""
    source_url = _YAHOO_QUOTE_URL_TEMPLATE.format(yahoo_symbol=ticker.yahoo_symbol)
    cache_key = f"yf_info:{ticker.yahoo_symbol}"

    cached = cache.get(cache_key, ttl_seconds=config.network.cache_ttl_seconds)
    if cached is not None:
        if not isinstance(cached.payload, dict):
            raise DataShapeError(f"Expected dict payload in cache for {ticker.yahoo_symbol}")
        return build_snapshot_from_info(
            ticker=ticker,
            info=cached.payload,
            source_url=cached.source_url,
            fetched_at=cached.fetched_at,
            tracked_fields=config.data_quality.tracked_fields,
        )

    rate_limiter.wait(source_url)
    info = info_fetcher(ticker.yahoo_symbol)
    entry = cache.set(cache_key, source_url=source_url, payload=info)
    return build_snapshot_from_info(
        ticker=ticker,
        info=entry.payload,
        source_url=entry.source_url,
        fetched_at=entry.fetched_at,
        tracked_fields=config.data_quality.tracked_fields,
    )
