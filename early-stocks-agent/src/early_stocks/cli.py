"""CLI entrypoint for early-stocks-agent (Milestone 1: data + screen)."""

from __future__ import annotations

import argparse
import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Sequence

from dotenv import load_dotenv

from early_stocks.cache import DiskCache, RateLimiter
from early_stocks.config import load_screening_config, load_themes_config
from early_stocks.models import ScreenDecision, StockSnapshot
from early_stocks.screen import screen_snapshots
from early_stocks.sources.nse_universe import load_nse_universe
from early_stocks.sources.yfinance_source import fetch_stock_snapshot

logger = logging.getLogger(__name__)


def build_parser() -> argparse.ArgumentParser:
    """Create CLI argument parser."""
    parser = argparse.ArgumentParser(
        prog="early-stocks",
        description="Personal NSE/BSE small & micro-cap research scanner (research leads only).",
    )
    parser.add_argument(
        "--project-dir",
        type=Path,
        default=Path.cwd(),
        help="Root directory containing config/ and data/ (defaults to cwd).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=25,
        help="Maximum number of universe tickers to fetch and screen (default: 25).",
    )
    parser.add_argument(
        "--symbols",
        nargs="*",
        default=None,
        help="Optional explicit NSE symbols to screen (e.g. --symbols KAYNES DATAPATTNS).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output JSON path (defaults to data/output/screen_<timestamp>.json).",
    )
    parser.add_argument(
        "--log-level",
        default="INFO",
        choices=["DEBUG", "INFO", "WARNING", "ERROR"],
        help="Logging verbosity.",
    )
    return parser


def run_screen(
    project_dir: Path,
    limit: int = 25,
    symbols: list[str] | None = None,
    output_path: Path | None = None,
) -> Path:
    """Execute Milestone 1 data fetch + deterministic screening pipeline."""
    load_dotenv(project_dir / ".env")

    screening_cfg = load_screening_config(project_dir / "config" / "screening.yaml")
    themes_cfg = load_themes_config(project_dir / "config" / "themes.yaml")

    cache = DiskCache(project_dir / "data" / "cache")
    rate_limiter = RateLimiter(screening_cfg.network.min_request_interval_seconds)

    universe = load_nse_universe(screening_cfg, cache=cache, rate_limiter=rate_limiter)

    if symbols:
        wanted = {s.strip().upper() for s in symbols if s.strip()}
        selected = [t for t in universe if t.symbol.upper() in wanted]
    else:
        selected = universe[: max(limit, 0)]

    logger.info("Fetching snapshots for %d tickers", len(selected))
    snapshots: list[StockSnapshot] = []
    errors: list[dict[str, str]] = []

    for ticker in selected:
        try:
            snapshots.append(
                fetch_stock_snapshot(
                    ticker=ticker,
                    config=screening_cfg,
                    cache=cache,
                    rate_limiter=rate_limiter,
                )
            )
        except Exception as exc:
            logger.warning("Failed to fetch snapshot for %s: %s", ticker.yahoo_symbol, exc)
            errors.append({"symbol": ticker.symbol, "error": str(exc)})

    decisions: list[ScreenDecision] = screen_snapshots(
        snapshots=snapshots,
        config=screening_cfg,
        themes=themes_cfg,
    )

    passed = [d for d in decisions if d.passed]
    out_file = output_path or (
        project_dir
        / "data"
        / "output"
        / f"screen_{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}.json"
    )
    out_file.parent.mkdir(parents=True, exist_ok=True)

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "disclaimer": "Research leads only. Not investment advice. Does not place orders.",
        "summary": {
            "universe_size": len(universe),
            "screened_count": len(decisions),
            "passed_count": len(passed),
            "fetch_error_count": len(errors),
        },
        "passed": [d.to_dict() for d in passed],
        "rejected": [d.to_dict() for d in decisions if not d.passed],
        "fetch_errors": errors,
    }
    out_file.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    logger.info(
        "Screen complete: %d/%d passed (%d fetch errors). Output: %s",
        len(passed),
        len(decisions),
        len(errors),
        out_file,
    )
    return out_file


def main(argv: Sequence[str] | None = None) -> int:
    """CLI main function."""
    parser = build_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=getattr(logging, args.log_level),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    run_screen(
        project_dir=args.project_dir,
        limit=args.limit,
        symbols=args.symbols,
        output_path=args.output,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
