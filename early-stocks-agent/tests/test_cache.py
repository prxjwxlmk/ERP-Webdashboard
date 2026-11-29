"""Offline tests for early_stocks.cache."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest
import requests

from early_stocks.cache import DiskCache, RateLimiter, fetch_text_cached
from early_stocks.models import DataShapeError


def test_disk_cache_hit_and_expiry(tmp_path: Path) -> None:
    now = [datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)]
    cache = DiskCache(tmp_path, now_fn=lambda: now[0])

    cache.set("k1", source_url="https://example.com/a", payload={"x": 1})
    hit = cache.get("k1", ttl_seconds=60)
    assert hit is not None
    assert hit.payload == {"x": 1}
    assert hit.source_url == "https://example.com/a"

    now[0] = now[0] + timedelta(seconds=61)
    assert cache.get("k1", ttl_seconds=60) is None


def test_corrupt_cache_fails_loudly(tmp_path: Path) -> None:
    cache = DiskCache(tmp_path)
    entry_path = cache._path_for_key("bad")
    entry_path.write_text("{not valid json", encoding="utf-8")

    with pytest.raises(DataShapeError, match="Corrupt cache file"):
        cache.get("bad", ttl_seconds=60)


def test_rate_limiter_waits_per_host() -> None:
    clock = [100.0]
    sleeps: list[float] = []

    def fake_time() -> float:
        return clock[0]

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        clock[0] += seconds

    limiter = RateLimiter(min_interval_seconds=1.0, time_fn=fake_time, sleep_fn=fake_sleep)
    limiter.wait("https://example.com/1")
    clock[0] += 0.25
    limiter.wait("https://example.com/2")
    limiter.wait("https://other.org/1")

    assert sleeps == [pytest.approx(0.75)]


def test_fetch_text_cached_uses_cache_without_network(tmp_path: Path) -> None:
    cache = DiskCache(tmp_path)
    limiter = RateLimiter(0.0)
    session = MagicMock(spec=requests.Session)
    resp = MagicMock()
    resp.text = "SYMBOL,NAME OF COMPANY,SERIES\nTCS,TCS Ltd,EQ\n"
    resp.raise_for_status.return_value = None
    session.get.return_value = resp

    first = fetch_text_cached(
        url="https://example.com/eq.csv",
        cache=cache,
        rate_limiter=limiter,
        ttl_seconds=300,
        timeout_seconds=5.0,
        session=session,
    )
    second = fetch_text_cached(
        url="https://example.com/eq.csv",
        cache=cache,
        rate_limiter=limiter,
        ttl_seconds=300,
        timeout_seconds=5.0,
        session=session,
    )

    assert first.payload == second.payload
    assert session.get.call_count == 1
