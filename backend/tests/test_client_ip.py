"""SEC-001: the client address must not be spoofable through a client-supplied X-Forwarded-For."""

from types import SimpleNamespace

import pytest

from app import rate_limit
from app.config import get_settings


def _request(forwarded=None, host="10.0.0.9"):
    headers = {"x-forwarded-for": forwarded} if forwarded is not None else {}
    return SimpleNamespace(headers=headers, client=SimpleNamespace(host=host))


@pytest.fixture
def proxied(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "trust_proxy_headers", True)
    monkeypatch.setattr(settings, "trusted_proxy_hops", 1)
    return settings


def test_header_ignored_unless_proxy_trusted(monkeypatch):
    monkeypatch.setattr(get_settings(), "trust_proxy_headers", False)
    assert rate_limit.client_ip(_request("1.2.3.4")) == "10.0.0.9"


def test_spoofed_leftmost_entry_is_ignored(proxied):
    # client sent "6.6.6.6"; our proxy appended the real address
    assert rate_limit.client_ip(_request("6.6.6.6, 203.0.113.7")) == "203.0.113.7"


def test_overwriting_proxy_still_works(proxied):
    assert rate_limit.client_ip(_request("203.0.113.7")) == "203.0.113.7"


def test_two_trusted_hops(proxied, monkeypatch):
    monkeypatch.setattr(proxied, "trusted_proxy_hops", 2)
    assert rate_limit.client_ip(_request("6.6.6.6, 203.0.113.7, 10.1.1.1")) == "203.0.113.7"


def test_missing_header_falls_back_to_socket(proxied):
    assert rate_limit.client_ip(_request(None)) == "10.0.0.9"
