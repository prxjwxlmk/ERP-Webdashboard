"""Offline tests for early_stocks.sources.nse_universe."""

import pytest

from early_stocks.models import DataShapeError
from early_stocks.sources.nse_universe import parse_nse_equity_csv


def test_parse_nse_equity_csv_filters_series_and_keeps_provenance() -> None:
    csv_text = (
        "SYMBOL,NAME OF COMPANY,SERIES,ISIN NUMBER\n"
        "KAYNES,Kaynes Technology India Limited,EQ,INE918Z01012\n"
        "SMESTOCK,SME Tech Limited,SM,INE000000001\n"
        "DEBENTURE,Some Debt Instrument,N1,INE000000002\n"
    )
    tickers = parse_nse_equity_csv(
        csv_text=csv_text,
        source_url="https://archives.nseindia.com/content/equities/EQUITY_L.csv",
        fetched_at="2026-11-29T12:00:00+00:00",
    )

    assert [t.symbol for t in tickers] == ["KAYNES", "SMESTOCK"]
    assert tickers[0].yahoo_symbol == "KAYNES.NS"
    assert tickers[0].source_url.endswith("EQUITY_L.csv")
    assert tickers[0].fetched_at == "2026-11-29T12:00:00+00:00"


def test_parse_nse_equity_csv_fails_on_missing_columns() -> None:
    with pytest.raises(DataShapeError, match="missing required columns"):
        parse_nse_equity_csv(
            csv_text="TICKER,COMPANY\nABC,ABC Ltd\n",
            source_url="https://example.com/eq.csv",
            fetched_at="2026-11-29T12:00:00+00:00",
        )
