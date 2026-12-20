import re

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.cors import allowed_origin_regex, allowed_origins, is_local_install


def test_cors_preflight_allows_localhost_frontend_aliases(client: TestClient) -> None:
    for origin in ("http://localhost:3001", "http://127.0.0.1:3001"):
        response = client.options(
            "/conferences/00000000-0000-0000-0000-000000000000/papers",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin


def test_cors_exposes_pdf_range_headers(client: TestClient) -> None:
    response = client.get("/health", headers={"Origin": "http://localhost:3001"})

    exposed_headers = response.headers["access-control-expose-headers"]
    assert response.status_code == 200
    assert "Accept-Ranges" in exposed_headers
    assert "Content-Range" in exposed_headers


def test_production_settings_rejects_development_jwt_secret() -> None:
    with pytest.raises(ValueError, match="JWT_SECRET"):
        Settings(app_environment="production", jwt_secret="development-only-secret-change-before-use-123456")


def test_production_settings_rejects_short_jwt_secret() -> None:
    with pytest.raises(ValueError, match="at least 32 characters"):
        Settings(app_environment="production", jwt_secret="too-short")


def test_api_responses_carry_security_headers(client) -> None:
    response = client.get("/health")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["cache-control"] == "no-store"
    assert "default-src 'none'" in response.headers["content-security-policy"]


def test_cors_preflight_still_works_with_security_headers(client) -> None:
    response = client.options(
        "/conferences",
        headers={"Origin": "http://localhost:3001", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"},
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:3001"


# --- Which origins are allowed (app/cors.py) ---------------------------------------------------------
_PROD_SECRET = "a-production-secret-that-is-long-enough-1234567890"


def _settings(**values) -> Settings:
    values.setdefault("app_environment", "production")
    values.setdefault("jwt_secret", _PROD_SECRET)
    return Settings(_env_file=None, **values)


def _regex_allows(settings: Settings, origin: str) -> bool:
    pattern = allowed_origin_regex(settings)
    return bool(pattern and re.fullmatch(pattern, origin))


@pytest.mark.parametrize(
    "origin",
    [
        "http://127.0.0.1:3001",
        "http://localhost:3000",
        "http://192.168.1.20:3001",
        "http://10.0.0.7:3001",
        "http://172.20.5.9:3001",
        "http://[::1]:3001",
        "http://cbm-laptop.local:3001",
    ],
)
def test_local_install_in_production_mode_allows_local_network_origins(origin: str) -> None:
    # A local install runs in production mode by default; opening it from 127.0.0.1, another port or a
    # phone on the same Wi-Fi must not end in a "could not reach the server" error.
    settings = _settings(frontend_origin="http://localhost:3001")
    assert is_local_install(settings)
    assert _regex_allows(settings, origin)


@pytest.mark.parametrize(
    "origin",
    ["https://evil.example.com", "http://172.32.0.1:3001", "http://8.8.8.8", "http://localhost.evil.com", "null"],
)
def test_local_network_rule_rejects_public_origins(origin: str) -> None:
    settings = _settings(frontend_origin="http://localhost:3001")
    assert not _regex_allows(settings, origin)


def test_public_deployment_stays_strict() -> None:
    settings = _settings(frontend_origin="https://books.example.edu")
    assert not is_local_install(settings)
    assert allowed_origin_regex(settings) is None
    assert allowed_origins(settings) == ["https://books.example.edu"]


def test_extra_origins_and_localhost_alias() -> None:
    settings = _settings(
        frontend_origin="http://localhost:3001/",
        frontend_origins=" https://books.example.edu , https://www.books.example.edu/ ,",
        cors_allow_local_network=False,
    )
    assert allowed_origins(settings) == [
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "https://books.example.edu",
        "https://www.books.example.edu",
    ]
    assert allowed_origin_regex(settings) is None


def test_local_network_rule_can_be_forced_on_for_a_public_domain() -> None:
    settings = _settings(frontend_origin="https://books.example.edu", cors_allow_local_network=True)
    assert _regex_allows(settings, "http://192.168.0.4:3001")


def test_cors_preflight_allows_a_phone_on_the_same_network(client: TestClient) -> None:
    origin = "http://192.168.1.20:3001"
    response = client.options(
        "/auth/login",
        headers={"Origin": origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-cbm-session"},
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert response.headers["access-control-allow-credentials"] == "true"


def test_cors_preflight_refuses_an_unknown_public_origin(client: TestClient) -> None:
    response = client.options(
        "/auth/login",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "POST"},
    )
    assert "access-control-allow-origin" not in response.headers
