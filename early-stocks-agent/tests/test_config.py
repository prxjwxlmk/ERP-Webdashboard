"""Offline tests for early_stocks.config."""

from pathlib import Path

import pytest

from early_stocks.config import ConfigError, load_screening_config, load_themes_config

PROJECT_DIR = Path(__file__).resolve().parents[1]


def test_load_project_configs() -> None:
    screening = load_screening_config(PROJECT_DIR / "config" / "screening.yaml")
    assert screening.market_cap.min_inr_cr > 0
    assert screening.market_cap.max_inr_cr > screening.market_cap.min_inr_cr
    assert screening.network.request_timeout_seconds > 0

    themes = load_themes_config(PROJECT_DIR / "config" / "themes.yaml")
    assert len(themes) >= 1
    assert all(t.id and t.keywords for t in themes)


def test_missing_config_fails_loudly(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="not found"):
        load_screening_config(tmp_path / "missing.yaml")


def test_invalid_market_cap_bounds_fail_loudly(tmp_path: Path) -> None:
    bad_cfg = tmp_path / "screening.yaml"
    bad_cfg.write_text(
        """
market_cap_inr_cr:
  min: 5000
  max: 100
liquidity:
  min_avg_daily_volume: 1000
  min_avg_daily_turnover_inr_lakhs: 5.0
fundamentals:
  max_pe_ratio: 50.0
  max_debt_to_equity: 2.0
  require_positive_revenue_growth: false
data_quality:
  tracked_fields: [market_cap_inr_cr]
  fail_on_missing_market_cap: true
network:
  cache_ttl_seconds: 60
  universe_cache_ttl_seconds: 60
  request_timeout_seconds: 5.0
  min_request_interval_seconds: 0.1
  max_retries: 1
universe:
  nse_equity_list_url: "https://example.com/eq.csv"
  default_exchange_suffix: ".NS"
""",
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="Invalid market_cap_inr_cr bounds"):
        load_screening_config(bad_cfg)


def test_duplicate_theme_id_fails_loudly(tmp_path: Path) -> None:
    bad_themes = tmp_path / "themes.yaml"
    bad_themes.write_text(
        """
themes:
  - id: ai_cloud
    name: "AI"
    keywords: [ai]
    sectors: [Technology]
  - id: ai_cloud
    name: "AI Duplicate"
    keywords: [cloud]
    sectors: [Technology]
""",
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="Duplicate theme id"):
        load_themes_config(bad_themes)
