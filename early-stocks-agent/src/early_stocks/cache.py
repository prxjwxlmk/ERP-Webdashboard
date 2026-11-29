"""Disk cache (data/cache), polite per-host rate limiter, and HTTP fetch helper."""

from __future__ import annotations

import hashlib
import json
import logging
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import requests

from early_stocks.models import DataShapeError

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class CachedEntry:
    """Envelope stored in data/cache for any fetched resource."""

    source_url: str
    fetched_at: str
    payload: Any


class RateLimiter:
    """Polite per-host rate limiter."""

    def __init__(
        self,
        min_interval_seconds: float,
        time_fn: Callable[[], float] = time.monotonic,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        self._min_interval = min_interval_seconds
        self._time_fn = time_fn
        self._sleep_fn = sleep_fn
        self._last_request_by_host: dict[str, float] = {}

    def wait(self, url_or_host: str) -> None:
        """Sleep if needed so requests to the same host respect min_interval."""
        if self._min_interval <= 0:
            return
        parsed = urlparse(url_or_host)
        host = parsed.netloc or url_or_host
        now = self._time_fn()
        last = self._last_request_by_host.get(host)
        if last is not None:
            elapsed = now - last
            if elapsed < self._min_interval:
                delay = self._min_interval - elapsed
                logger.debug("Rate-limiting %s for %.3fs", host, delay)
                self._sleep_fn(delay)
        self._last_request_by_host[host] = self._time_fn()


class DiskCache:
    """JSON file cache under data/cache with TTL expiration."""

    def __init__(
        self,
        cache_dir: Path,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    def _path_for_key(self, key: str) -> Path:
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.json"

    def get(self, key: str, ttl_seconds: int) -> CachedEntry | None:
        """Return a valid CachedEntry if present and within TTL, else None."""
        path = self._path_for_key(key)
        if not path.exists():
            return None
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise DataShapeError(f"Corrupt cache file {path}: {exc}") from exc

        if not isinstance(raw, dict) or not {"source_url", "fetched_at", "payload"}.issubset(raw):
            raise DataShapeError(f"Unexpected cache envelope shape in {path}")

        try:
            fetched_dt = datetime.fromisoformat(raw["fetched_at"])
        except (TypeError, ValueError) as exc:
            raise DataShapeError(f"Invalid fetched_at timestamp in {path}: {exc}") from exc

        age_seconds = (self._now_fn() - fetched_dt).total_seconds()
        if age_seconds > ttl_seconds:
            logger.debug("Cache expired for key=%s (age=%.1fs > ttl=%ds)", key, age_seconds, ttl_seconds)
            return None

        return CachedEntry(
            source_url=str(raw["source_url"]),
            fetched_at=str(raw["fetched_at"]),
            payload=raw["payload"],
        )

    def set(self, key: str, source_url: str, payload: Any) -> CachedEntry:
        """Persist payload with current UTC ISO timestamp."""
        fetched_at = self._now_fn().isoformat()
        entry = CachedEntry(source_url=source_url, fetched_at=fetched_at, payload=payload)
        path = self._path_for_key(key)
        path.write_text(
            json.dumps(
                {
                    "source_url": entry.source_url,
                    "fetched_at": entry.fetched_at,
                    "payload": entry.payload,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        return entry


def fetch_text_cached(
    url: str,
    cache: DiskCache,
    rate_limiter: RateLimiter,
    ttl_seconds: int,
    timeout_seconds: float,
    max_retries: int = 2,
    session: requests.Session | None = None,
    headers: dict[str, str] | None = None,
) -> CachedEntry:
    """Fetch URL text with disk caching, polite rate-limiting, timeouts, and retries."""
    cache_key = f"http_text:{url}"
    cached = cache.get(cache_key, ttl_seconds=ttl_seconds)
    if cached is not None:
        if not isinstance(cached.payload, str):
            raise DataShapeError(f"Expected string payload in cache for {url}")
        return cached

    client = session or requests.Session()
    req_headers = headers or {
        "User-Agent": "early-stocks-agent/0.1 (personal-research-tool)",
        "Accept": "text/csv,application/json,text/plain,*/*",
    }

    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        rate_limiter.wait(url)
        try:
            resp = client.get(url, headers=req_headers, timeout=timeout_seconds)
            resp.raise_for_status()
            return cache.set(cache_key, source_url=url, payload=resp.text)
        except requests.RequestException as exc:
            last_exc = exc
            logger.warning("HTTP fetch attempt %d/%d failed for %s: %s", attempt + 1, max_retries + 1, url, exc)

    raise RuntimeError(f"Failed to fetch {url} after {max_retries + 1} attempts: {last_exc}") from last_exc
