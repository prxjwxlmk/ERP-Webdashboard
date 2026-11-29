"""Offline tests for early_stocks.cli."""

import json
import shutil
from pathlib import Path
from unittest.mock import patch

from early_stocks.cli import run_screen
from early_stocks.models import EquityTicker, StockSnapshot

PROJECT_DIR = Path(__file__).resolve().parents[1]


def test_run_screen_writes_json_report_offline(tmp_path: Path) -> None:
    shutil.copytree(PROJECT_DIR / "config", tmp_path / "config")

    fake_ticker = EquityTicker(
        symbol="MICROAI",
        company_name="Micro AI Cloud Ltd",
        exchange="NSE",
        yahoo_symbol="MICROAI.NS",
        series="EQ",
        isin="INE000000009",
        source_url="https://archives.nseindia.com/content/equities/EQUITY_L.csv",
        fetched_at="2026-11-29T12:00:00+00:00",
    )
    fake_snapshot = StockSnapshot(
        symbol="MICROAI",
        yahoo_symbol="MICROAI.NS",
        company_name="Micro AI Cloud Ltd",
        exchange="NSE",
        market_cap_inr_cr=400.0,
        current_price_inr=120.0,
        avg_daily_volume=25_000,
        avg_daily_turnover_inr_lakhs=30.0,
        pe_ratio=None,
        debt_to_equity=0.2,
        roe_pct=None,
        revenue_growth_yoy_pct=15.0,
        sector="Technology",
        industry="Software",
        business_summary="Enterprise cloud and artificial intelligence platform.",
        source_url="https://finance.yahoo.com/quote/MICROAI.NS",
        fetched_at="2026-11-29T12:01:00+00:00",
        data_gaps=("pe_ratio", "roe_pct"),
    )

    with (
        patch("early_stocks.cli.load_nse_universe", return_value=[fake_ticker]),
        patch("early_stocks.cli.fetch_stock_snapshot", return_value=fake_snapshot),
    ):
        out_path = run_screen(project_dir=tmp_path, limit=5)

    assert out_path.exists()
    data = json.loads(out_path.read_text(encoding="utf-8"))
    assert data["summary"]["passed_count"] == 1
    assert data["passed"][0]["symbol"] == "MICROAI"
    assert data["passed"][0]["data_gaps"] == ["pe_ratio", "roe_pct"]
    assert "not investment advice" in data["disclaimer"].lower()
