"""Which browser origins may call the API (CORS).

A browser blocks every API answer whose origin is not allowed, and the site then shows a network
error even though the API is running. The rules:

* FRONTEND_ORIGIN is always allowed. When it is ``localhost`` or ``127.0.0.1``, the other spelling
  on the same port is allowed too, because both open the same site.
* FRONTEND_ORIGINS adds more origins, separated by commas (for example a second domain).
* A local install (FRONTEND_ORIGIN on localhost, a private network address or a ``.local`` name, or
  APP_ENVIRONMENT=development/test) also allows any local or private-network origin on any port, so
  the site works from ``127.0.0.1``, another port, or a phone on the same Wi-Fi. A public deployment
  (FRONTEND_ORIGIN on a real domain) stays strict. CORS_ALLOW_LOCAL_NETWORK=true/false overrides this.
"""

from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit, urlunsplit

from app.config import Settings

# localhost, loopback, private IPv4 ranges (10/8, 172.16/12, 192.168/16) and mDNS ``.local`` names, on any port.
LOCAL_NETWORK_ORIGIN_REGEX = (
    r"https?://("
    r"localhost"
    r"|127(\.\d{1,3}){3}"
    r"|\[::1\]"
    r"|10(\.\d{1,3}){3}"
    r"|192\.168(\.\d{1,3}){2}"
    r"|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}"
    r"|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local"
    r")(:\d{1,5})?"
)

_LOCAL_ENVIRONMENTS = ("development", "test")


def _origin(value: str) -> str:
    """Normalise an origin: scheme://host[:port], lower case, no path or trailing slash."""
    parts = urlsplit(value.strip())
    if not parts.scheme or not parts.netloc:
        return ""
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), "", "", ""))


def is_local_host(host: str | None) -> bool:
    if not host:
        return False
    host = host.strip("[]").lower()
    if host == "localhost" or host.endswith(".local"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_private


def is_local_install(settings: Settings) -> bool:
    """True when the site is served from this computer or a private network, not a public domain."""
    if settings.app_environment.strip().lower() in _LOCAL_ENVIRONMENTS:
        return True
    return is_local_host(urlsplit(settings.frontend_origin.strip()).hostname)


def allowed_origins(settings: Settings) -> list[str]:
    origins: list[str] = []

    def add(value: str) -> None:
        origin = _origin(value)
        if origin and origin not in origins:
            origins.append(origin)

    add(settings.frontend_origin)
    parts = urlsplit(_origin(settings.frontend_origin))
    alias = {"localhost": "127.0.0.1", "127.0.0.1": "localhost"}.get(parts.hostname or "")
    if alias:
        netloc = alias + (f":{parts.port}" if parts.port else "")
        add(urlunsplit((parts.scheme, netloc, "", "", "")))
    for extra in settings.frontend_origins.split(","):
        add(extra)
    return origins


def allowed_origin_regex(settings: Settings) -> str | None:
    allow_local = settings.cors_allow_local_network
    if allow_local is None:
        allow_local = is_local_install(settings)
    return LOCAL_NETWORK_ORIGIN_REGEX if allow_local else None
