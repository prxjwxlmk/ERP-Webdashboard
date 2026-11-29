"""Typed data models for equity universe, stock snapshots, and screening results."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


class DataShapeError(ValueError):
    """Raised when an external data source or cache entry has an unexpected shape."""


@dataclass(frozen=True)
class EquityTicker:
    """An equity listing from an exchange universe."""

    symbol: str
    company_name: str
    exchange: str
    yahoo_symbol: str
    series: str | None
    isin: str | None
    source_url: str
    fetched_at: str


@dataclass(frozen=True)
class StockSnapshot:
    """Numeric & categorical snapshot for a single stock.

    Missing numeric or categorical fields are ALWAYS stored as None (null in JSON)
    and listed in `data_gaps`. They are never estimated or filled in.
    """

    symbol: str
    yahoo_symbol: str
    company_name: str
    exchange: str
    market_cap_inr_cr: float | None
    current_price_inr: float | None
    avg_daily_volume: int | None
    avg_daily_turnover_inr_lakhs: float | None
    pe_ratio: float | None
    debt_to_equity: float | None
    roe_pct: float | None
    revenue_growth_yoy_pct: float | None
    sector: str | None
    industry: str | None
    business_summary: str | None
    source_url: str
    fetched_at: str
    data_gaps: tuple[str, ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, Any]:
        """Serialize snapshot to a JSON-compatible dictionary."""
        data = asdict(self)
        data["data_gaps"] = list(self.data_gaps)
        return data


@dataclass(frozen=True)
class ScreenDecision:
    """Result of applying screening rules to a single StockSnapshot."""

    symbol: str
    yahoo_symbol: str
    company_name: str
    passed: bool
    reasons: tuple[str, ...]
    matched_themes: tuple[str, ...]
    data_gaps: tuple[str, ...]
    snapshot: StockSnapshot

    def to_dict(self) -> dict[str, Any]:
        """Serialize decision to a JSON-compatible dictionary."""
        return {
            "symbol": self.symbol,
            "yahoo_symbol": self.yahoo_symbol,
            "company_name": self.company_name,
            "passed": self.passed,
            "reasons": list(self.reasons),
            "matched_themes": list(self.matched_themes),
            "data_gaps": list(self.data_gaps),
            "snapshot": self.snapshot.to_dict(),
        }
