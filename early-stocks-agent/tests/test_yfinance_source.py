"""Offline tests for early_stocks.sources.yfinance_source."""

from pathlib import Path

import pytest

from early_stocks.cache import DiskCache, RateLimiter
from early_stocks.config import load_screening_config
from early_stocks.models import DataShapeError, EquityTicker
from early_stocks.sources.yfinance_source import build_snapshot_from_info, fetch_stock_snapshot

PROJECT_DIR = Path(__file__).resolve().parents[1]


def _sample_ticker() -> EquityTicker:
    return EquityTicker(
        symbol="KAYNES",
        company_name="Kaynes Technology India Limited",
        exchange="NSE",
        yahoo_symbol="KAYNES.NS",
        series="EQ",
        isin="INE918Z01012",
        source_url="https://archives.nseindia.com/content/equities/EQUITY_L.csv",
        fetched_at="2026-11-29T12:00:00+00:00",
    )


def test_build_snapshot_preserves_nulls_and_reports_gaps() -> None:
    cfg = load_screening_config(PROJECT_DIR / "config" / "screening.yaml")
    info = {
        "marketCap": 25_000_000_000,  # 2500 Cr INR
        "currentPrice": 500.0,
        "averageVolume": 50_000,
        # trailingPE, debtToEquity, returnOnEquity, revenueGrowth, sector, industry intentionally omitted
    }
    snap = build_snapshot_from_info(
        ticker=_sample_ticker(),
        info=info,
        source_url="https://finance.yahoo.com/quote/KAYNES.NS",
        fetched_at="2026-11-29T12:05:00+00:00",
        tracked_fields=cfg.data_quality.tracked_fields,
    )

    assert snap.market_cap_inr_cr == pytest.approx(2500.0)
    assert snap.current_price_inr == pytest.approx(500.0)
    assert snap.avg_daily_turnover_inr_lakhs == pytest.approx(250.0)
    assert snap.pe_ratio is None
    assert snap.debt_to_equity is None
    assert "pe_ratio" in snap.data_gaps
    assert "sector" in snap.data_gaps


def test_fetch_stock_snapshot_uses_cache(tmp_path: Path) -> None:
    cfg = load_screening_config(PROJECT_DIR / "config" / "screening.yaml")
    cache = DiskCache(tmp_path)
    limiter = RateLimiter(0.0)
    calls = 0

    def fake_fetcher(_symbol: str) -> dict:
        nonlocal calls
        calls += 1
        return {"marketCap": 10_000_000_000, "currentPrice": 200.0, "averageVolume": 20_000}

    first = fetch_stock_snapshot(_sample_ticker(), cfg, cache, limiter, info_fetcher=fake_fetcher)
    second = fetch_stock_snapshot(_sample_ticker(), cfg, cache, limiter, info_fetcher=fake_fetcher)

    assert calls == 1
    assert first.market_cap_inr_cr == pytest.approx(1000.0)
    assert second.market_cap_inr_cr == pytest.approx(1000.0)


def test_build_snapshot_rejects_non_dict() -> None:
    with pytest.raises(DataShapeError, match="Expected dict"):
        build_snapshot_from_info(
            ticker=_sample_ticker(),
            info=["bad"],  # type: ignore[arg-type]
            source_url="https://example.com",
            fetched_at="2026-11-29T12:00:00+00:00",
            tracked_fields=("market_cap_inr_cr",),
        )
