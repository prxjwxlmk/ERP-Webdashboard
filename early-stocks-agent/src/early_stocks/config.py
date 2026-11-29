"""Configuration loader and validator for config/*.yaml."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

logger = logging.getLogger(__name__)


class ConfigError(ValueError):
    """Raised when a YAML configuration file is missing or has an invalid shape."""


@dataclass(frozen=True)
class MarketCapBounds:
    min_inr_cr: float
    max_inr_cr: float


@dataclass(frozen=True)
class LiquidityThresholds:
    min_avg_daily_volume: int
    min_avg_daily_turnover_inr_lakhs: float


@dataclass(frozen=True)
class FundamentalThresholds:
    max_pe_ratio: float | None
    max_debt_to_equity: float | None
    require_positive_revenue_growth: bool


@dataclass(frozen=True)
class DataQualityConfig:
    tracked_fields: tuple[str, ...]
    fail_on_missing_market_cap: bool


@dataclass(frozen=True)
class NetworkConfig:
    cache_ttl_seconds: int
    universe_cache_ttl_seconds: int
    request_timeout_seconds: float
    min_request_interval_seconds: float
    max_retries: int


@dataclass(frozen=True)
class UniverseConfig:
    nse_equity_list_url: str
    default_exchange_suffix: str


@dataclass(frozen=True)
class ScreeningConfig:
    market_cap: MarketCapBounds
    liquidity: LiquidityThresholds
    fundamentals: FundamentalThresholds
    data_quality: DataQualityConfig
    network: NetworkConfig
    universe: UniverseConfig


@dataclass(frozen=True)
class ThemeDefinition:
    id: str
    name: str
    keywords: tuple[str, ...]
    sectors: tuple[str, ...]


def _load_yaml_mapping(path: Path) -> dict[str, Any]:
    if not path.exists():
        raise ConfigError(f"Configuration file not found: {path}")
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise ConfigError(f"Failed to parse YAML in {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ConfigError(f"Expected top-level mapping in {path}, got {type(raw).__name__}")
    return raw


def _require_section(data: dict[str, Any], key: str, path: Path) -> dict[str, Any]:
    val = data.get(key)
    if not isinstance(val, dict):
        raise ConfigError(f"Missing or invalid mapping section '{key}' in {path}")
    return val


def _require_number(section: dict[str, Any], key: str, context: str) -> float:
    val = section.get(key)
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ConfigError(f"Expected numeric '{key}' in {context}, got {val!r}")
    return float(val)


def _optional_number(section: dict[str, Any], key: str, context: str) -> float | None:
    val = section.get(key)
    if val is None:
        return None
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ConfigError(f"Expected numeric or null '{key}' in {context}, got {val!r}")
    return float(val)


def _require_str(section: dict[str, Any], key: str, context: str) -> str:
    val = section.get(key)
    if not isinstance(val, str) or not val.strip():
        raise ConfigError(f"Expected non-empty string '{key}' in {context}, got {val!r}")
    return val.strip()


def _require_bool(section: dict[str, Any], key: str, context: str) -> bool:
    val = section.get(key)
    if not isinstance(val, bool):
        raise ConfigError(f"Expected boolean '{key}' in {context}, got {val!r}")
    return val


def _require_str_tuple(section: dict[str, Any], key: str, context: str) -> tuple[str, ...]:
    val = section.get(key)
    if not isinstance(val, list) or not all(isinstance(x, str) and x.strip() for x in val):
        raise ConfigError(f"Expected list of non-empty strings '{key}' in {context}")
    return tuple(x.strip() for x in val)


def load_screening_config(path: Path) -> ScreeningConfig:
    """Load and validate screening.yaml into a ScreeningConfig."""
    raw = _load_yaml_mapping(path)

    mc_raw = _require_section(raw, "market_cap_inr_cr", path)
    min_mc = _require_number(mc_raw, "min", "market_cap_inr_cr")
    max_mc = _require_number(mc_raw, "max", "market_cap_inr_cr")
    if min_mc < 0 or max_mc <= min_mc:
        raise ConfigError(f"Invalid market_cap_inr_cr bounds: min={min_mc}, max={max_mc}")

    liq_raw = _require_section(raw, "liquidity", path)
    min_vol = int(_require_number(liq_raw, "min_avg_daily_volume", "liquidity"))
    min_turn = _require_number(liq_raw, "min_avg_daily_turnover_inr_lakhs", "liquidity")
    if min_vol < 0 or min_turn < 0:
        raise ConfigError("Liquidity thresholds must be non-negative")

    fund_raw = _require_section(raw, "fundamentals", path)
    fundamentals = FundamentalThresholds(
        max_pe_ratio=_optional_number(fund_raw, "max_pe_ratio", "fundamentals"),
        max_debt_to_equity=_optional_number(fund_raw, "max_debt_to_equity", "fundamentals"),
        require_positive_revenue_growth=_require_bool(
            fund_raw, "require_positive_revenue_growth", "fundamentals"
        ),
    )

    dq_raw = _require_section(raw, "data_quality", path)
    data_quality = DataQualityConfig(
        tracked_fields=_require_str_tuple(dq_raw, "tracked_fields", "data_quality"),
        fail_on_missing_market_cap=_require_bool(
            dq_raw, "fail_on_missing_market_cap", "data_quality"
        ),
    )

    net_raw = _require_section(raw, "network", path)
    network = NetworkConfig(
        cache_ttl_seconds=int(_require_number(net_raw, "cache_ttl_seconds", "network")),
        universe_cache_ttl_seconds=int(
            _require_number(net_raw, "universe_cache_ttl_seconds", "network")
        ),
        request_timeout_seconds=_require_number(net_raw, "request_timeout_seconds", "network"),
        min_request_interval_seconds=_require_number(
            net_raw, "min_request_interval_seconds", "network"
        ),
        max_retries=int(_require_number(net_raw, "max_retries", "network")),
    )
    if network.request_timeout_seconds <= 0 or network.min_request_interval_seconds < 0:
        raise ConfigError("Invalid network timeout or rate-limit interval")

    uni_raw = _require_section(raw, "universe", path)
    universe = UniverseConfig(
        nse_equity_list_url=_require_str(uni_raw, "nse_equity_list_url", "universe"),
        default_exchange_suffix=_require_str(uni_raw, "default_exchange_suffix", "universe"),
    )

    logger.debug("Loaded screening config from %s", path)
    return ScreeningConfig(
        market_cap=MarketCapBounds(min_inr_cr=min_mc, max_inr_cr=max_mc),
        liquidity=LiquidityThresholds(
            min_avg_daily_volume=min_vol,
            min_avg_daily_turnover_inr_lakhs=min_turn,
        ),
        fundamentals=fundamentals,
        data_quality=data_quality,
        network=network,
        universe=universe,
    )


def load_themes_config(path: Path) -> tuple[ThemeDefinition, ...]:
    """Load and validate themes.yaml into ThemeDefinition objects."""
    raw = _load_yaml_mapping(path)
    items = raw.get("themes")
    if not isinstance(items, list) or not items:
        raise ConfigError(f"Expected non-empty 'themes' list in {path}")

    themes: list[ThemeDefinition] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            raise ConfigError(f"Theme entry #{idx} in {path} must be a mapping")
        theme_id = _require_str(item, "id", f"themes[{idx}]")
        if theme_id in seen_ids:
            raise ConfigError(f"Duplicate theme id '{theme_id}' in {path}")
        seen_ids.add(theme_id)
        themes.append(
            ThemeDefinition(
                id=theme_id,
                name=_require_str(item, "name", f"themes[{idx}]"),
                keywords=tuple(
                    kw.lower()
                    for kw in _require_str_tuple(item, "keywords", f"themes[{idx}]")
                ),
                sectors=_require_str_tuple(item, "sectors", f"themes[{idx}]"),
            )
        )

    logger.debug("Loaded %d themes from %s", len(themes), path)
    return tuple(themes)
