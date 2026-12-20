"""In-memory sliding-window limiter for credential endpoints (login, password reset).

Each key (for example ``"<email>|<client ip>"``) may fail ``max_attempts`` times inside
``window_seconds``. Reaching the limit locks that key for ``lockout_seconds``; while locked,
``retry_after`` returns the seconds left so the API can answer ``429`` with ``Retry-After``.
A successful attempt clears the key.

The state lives in this process. That is correct for one API worker. With several workers or
servers each one counts separately, so production should back the same interface with Redis.
Memory is bounded: the oldest keys are dropped once ``max_keys`` is exceeded.
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable


class AttemptLimiter:
    def __init__(
        self,
        max_attempts: int,
        window_seconds: float,
        lockout_seconds: float | None = None,
        *,
        max_keys: int = 50_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if max_attempts < 1 or window_seconds <= 0:
            raise ValueError("max_attempts must be >= 1 and window_seconds > 0")
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.lockout_seconds = lockout_seconds if lockout_seconds is not None else window_seconds
        self.max_keys = max_keys
        self._clock = clock
        self._lock = threading.Lock()
        self._failures: dict[str, deque[float]] = {}
        self._locked_until: dict[str, float] = {}

    def retry_after(self, key: str) -> int:
        """Seconds until *key* may try again, or 0 when it is not locked."""
        with self._lock:
            until = self._locked_until.get(key)
            if until is None:
                return 0
            remaining = until - self._clock()
            if remaining <= 0:
                del self._locked_until[key]
                self._failures.pop(key, None)
                return 0
            return math.ceil(remaining)

    def record_failure(self, key: str) -> None:
        with self._lock:
            now = self._clock()
            attempts = self._failures.setdefault(key, deque())
            attempts.append(now)
            while attempts and attempts[0] <= now - self.window_seconds:
                attempts.popleft()
            if len(attempts) >= self.max_attempts:
                self._locked_until[key] = now + self.lockout_seconds
            self._trim(now)

    def reset(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)
            self._locked_until.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._failures.clear()
            self._locked_until.clear()

    def _trim(self, now: float) -> None:
        if len(self._failures) <= self.max_keys:
            return
        expired = [key for key, until in self._locked_until.items() if until <= now]
        for key in expired:
            self._locked_until.pop(key, None)
            self._failures.pop(key, None)
        while len(self._failures) > self.max_keys:
            oldest = next(iter(self._failures))
            self._failures.pop(oldest, None)
            self._locked_until.pop(oldest, None)


class _Limiters:
    """The limiters the API uses, built from settings on first use."""

    def __init__(self) -> None:
        from app.config import get_settings

        settings = get_settings()
        window = settings.login_window_seconds
        lockout = settings.login_lockout_seconds
        self.login_account = AttemptLimiter(settings.login_max_failures, window, lockout)
        self.login_ip = AttemptLimiter(settings.login_max_failures_per_ip, window, lockout)
        self.reset_request = AttemptLimiter(settings.password_reset_max_requests, settings.password_reset_window_seconds)
        self.reset_ip = AttemptLimiter(settings.password_reset_max_requests * 4, settings.password_reset_window_seconds)
        self.reset_guess = AttemptLimiter(10, window, lockout)  # wrong or expired reset tokens, per client IP


_limiters: _Limiters | None = None
_guard = threading.Lock()


def limiters() -> _Limiters:
    global _limiters
    with _guard:
        if _limiters is None:
            _limiters = _Limiters()
        return _limiters


def reset_limiters() -> None:
    """Forget all counters and re-read the settings. Used by tests."""
    global _limiters
    with _guard:
        _limiters = None


def client_ip(request) -> str:  # type: ignore[no-untyped-def]
    """The caller's address. X-Forwarded-For is honoured only when TRUST_PROXY_HEADERS is on."""
    from app.config import get_settings

    if get_settings().trust_proxy_headers:
        forwarded = request.headers.get("x-forwarded-for", "")
        hops = [part.strip() for part in forwarded.split(",") if part.strip()]
        if hops:
            # Entries are appended by each proxy, so only the right-most ones are trustworthy: the
            # left-most is whatever the client chose to send. Count back over the proxies we trust.
            return hops[max(len(hops) - get_settings().trusted_proxy_hops, 0)][:64]
    return (request.client.host if request.client else "unknown")[:64]
