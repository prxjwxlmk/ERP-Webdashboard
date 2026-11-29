"""Offline tests for early_stocks.screen."""

from pathlib import Path

from early_stocks.config import load_screening_config, load_themes_config
from early_stocks.models import StockSnapshot
from early_stocks.screen import evaluate_snapshot, screen_snapshots

PROJECT_DIR = Path(__file__).resolve().parents[1]


def _make_snapshot(**overrides) -> StockSnapshot:
    base = dict(
        symbol="TESTTECH",
        yahoo_symbol="TESTTECH.NS",
        company_name="Test Semiconductor & PCB Systems Ltd",
        exchange="NSE",
        market_cap_inr_cr=850.0,
        current_price_inr=250.0,
        avg_daily_volume=30_000,
        avg_daily_turnover_inr_lakhs=75.0,
        pe_ratio=35.0,
        debt_to_equity=0.4,
        roe_pct=18.0,
        revenue_growth_yoy_pct=22.0,
        sector="Technology",
        industry="Semiconductors",
        business_summary="Designs embedded PCB and electronics manufacturing solutions.",
        source_url="https://finance.yahoo.com/quote/TESTTECH.NS",
        fetched_at="2026-11-29T12:00:00+00:00",
        data_gaps=(),
    )
    base.update(overrides)
    return StockSnapshot(**base)


def test_evaluate_snapshot_passes_and_matches_theme() -> None:
    cfg = load_screening_config(PROJECT_DIR / "config" / "screening.yaml")
    themes = load_themes_config(PROJECT_DIR / "config" / "themes.yaml")

    decision = evaluate_snapshot(_make_snapshot(), cfg, themes)
    assert decision.passed is True
    assert decision.reasons == ()
    assert "semiconductors_electronics" in decision.matched_themes


def test_evaluate_snapshot_rejects_large_cap_and_missing_mcap() -> None:
    cfg = load_screening_config(PROJECT_DIR / "config" / "screening.yaml")
    themes = load_themes_config(PROJECT_DIR / "config" / "themes.yaml")

    decisions = screen_snapshots(
        [
            _make_snapshot(symbol="LARGE", market_cap_inr_cr=25_000.0),
            _make_snapshot(symbol="NOMCAP", market_cap_inr_cr=None, data_gaps=("market_cap_inr_cr",)),
        ],
        cfg,
        themes,
    )

    assert decisions[0].passed is False
    assert any("market_cap_above_max" in r for r in decisions[0].reasons)
    assert decisions[1].passed is False
    assert "missing_market_cap" in decisions[1].reasons
    assert "market_cap_inr_cr" in decisions[1].data_gaps
