"""Pure screening functions for NSE/BSE small & micro-cap stocks (no LLM)."""

from __future__ import annotations

from typing import Iterable

from early_stocks.config import ScreeningConfig, ThemeDefinition
from early_stocks.models import ScreenDecision, StockSnapshot


def match_themes_deterministic(
    snapshot: StockSnapshot,
    themes: tuple[ThemeDefinition, ...],
) -> tuple[str, ...]:
    """Match a StockSnapshot to technology themes using configured keywords and sectors."""
    haystack = " ".join(
        part
        for part in (
            snapshot.company_name,
            snapshot.sector or "",
            snapshot.industry or "",
            snapshot.business_summary or "",
        )
        if part
    ).lower()

    matched: list[str] = []
    for theme in themes:
        keyword_hit = any(kw in haystack for kw in theme.keywords)
        if keyword_hit:
            matched.append(theme.id)
    return tuple(matched)


def evaluate_snapshot(
    snapshot: StockSnapshot,
    config: ScreeningConfig,
    themes: tuple[ThemeDefinition, ...],
) -> ScreenDecision:
    """Apply screening thresholds from config to a single StockSnapshot.

    Missing fields are never estimated; they are reported in `data_gaps` and
    evaluated strictly according to `config.data_quality`.
    """
    reasons: list[str] = []

    if snapshot.market_cap_inr_cr is None:
        if config.data_quality.fail_on_missing_market_cap:
            reasons.append("missing_market_cap")
    else:
        if snapshot.market_cap_inr_cr < config.market_cap.min_inr_cr:
            reasons.append(f"market_cap_below_min({snapshot.market_cap_inr_cr:.2f} < {config.market_cap.min_inr_cr:.2f})")
        elif snapshot.market_cap_inr_cr > config.market_cap.max_inr_cr:
            reasons.append(f"market_cap_above_max({snapshot.market_cap_inr_cr:.2f} > {config.market_cap.max_inr_cr:.2f})")

    if snapshot.avg_daily_volume is None:
        reasons.append("missing_avg_daily_volume")
    elif snapshot.avg_daily_volume < config.liquidity.min_avg_daily_volume:
        reasons.append(
            f"avg_volume_below_min({snapshot.avg_daily_volume} < {config.liquidity.min_avg_daily_volume})"
        )

    if snapshot.avg_daily_turnover_inr_lakhs is None:
        reasons.append("missing_avg_daily_turnover")
    elif snapshot.avg_daily_turnover_inr_lakhs < config.liquidity.min_avg_daily_turnover_inr_lakhs:
        reasons.append(
            f"avg_turnover_below_min({snapshot.avg_daily_turnover_inr_lakhs:.2f} < {config.liquidity.min_avg_daily_turnover_inr_lakhs:.2f})"
        )

    if (
        config.fundamentals.max_pe_ratio is not None
        and snapshot.pe_ratio is not None
        and snapshot.pe_ratio > config.fundamentals.max_pe_ratio
    ):
        reasons.append(f"pe_above_max({snapshot.pe_ratio:.2f} > {config.fundamentals.max_pe_ratio:.2f})")

    if (
        config.fundamentals.max_debt_to_equity is not None
        and snapshot.debt_to_equity is not None
        and snapshot.debt_to_equity > config.fundamentals.max_debt_to_equity
    ):
        reasons.append(
            f"debt_to_equity_above_max({snapshot.debt_to_equity:.2f} > {config.fundamentals.max_debt_to_equity:.2f})"
        )

    if config.fundamentals.require_positive_revenue_growth:
        if snapshot.revenue_growth_yoy_pct is None:
            reasons.append("missing_revenue_growth")
        elif snapshot.revenue_growth_yoy_pct <= 0:
            reasons.append(f"non_positive_revenue_growth({snapshot.revenue_growth_yoy_pct:.2f})")

    matched_themes = match_themes_deterministic(snapshot, themes)
    passed = len(reasons) == 0

    return ScreenDecision(
        symbol=snapshot.symbol,
        yahoo_symbol=snapshot.yahoo_symbol,
        company_name=snapshot.company_name,
        passed=passed,
        reasons=tuple(reasons),
        matched_themes=matched_themes,
        data_gaps=snapshot.data_gaps,
        snapshot=snapshot,
    )


def screen_snapshots(
    snapshots: Iterable[StockSnapshot],
    config: ScreeningConfig,
    themes: tuple[ThemeDefinition, ...],
) -> list[ScreenDecision]:
    """Evaluate a sequence of StockSnapshots and return decisions."""
    return [evaluate_snapshot(snap, config=config, themes=themes) for snap in snapshots]
