"""Cookie sessions + CSRF, and that bearer tokens keep working unchanged."""

import pytest
from fastapi.testclient import TestClient

from app.bootstrap_platform_admin import create_first_platform_admin
from app.main import app
from factories import DEFAULT_PASSWORD, auth_headers, email_for, register_university

UNI = {"X-CBM-Session": "university"}


def _cookie_login(client, email, scope="university"):
    response = client.post("/auth/login", headers={"X-CBM-Session": scope}, json={"email": email, "password": DEFAULT_PASSWORD})
    assert response.status_code == 200, response.text
    return response


def _csrf(client) -> dict:
    return {"X-CSRF-Token": client.cookies.get("cbm_csrf")}


def test_cookie_login_hides_the_token_and_sets_safe_cookies(client, db) -> None:
    register_university(client, "ck-a")
    client.cookies.clear()
    response = _cookie_login(client, email_for("ck-a"))
    assert response.json() == {"access_token": "", "token_type": "cookie"}
    cookies = response.headers.get_list("set-cookie")
    session = next(c for c in cookies if c.startswith("cbm_session_university="))
    csrf = next(c for c in cookies if c.startswith("cbm_csrf="))
    assert "HttpOnly" in session and "SameSite=strict" in session and "Path=/" in session
    assert "HttpOnly" not in csrf  # the page must read it to send it back
    assert "Secure" not in session  # tests run as development; production sets Secure (next test)
    me = client.get("/auth/me", headers=UNI)
    assert me.status_code == 200 and me.json()["email"] == email_for("ck-a")


def test_cookies_are_secure_in_production(client, monkeypatch, db) -> None:  # client installs the test DB
    from app.config import get_settings

    monkeypatch.setenv("SESSION_COOKIE_SECURE", "true")
    get_settings.cache_clear()
    try:
        with TestClient(app, base_url="https://testserver") as secure_client:
            register_university(secure_client, "ck-b")
            secure_client.cookies.clear()
            response = _cookie_login(secure_client, email_for("ck-b"))
            assert all("Secure" in c for c in response.headers.get_list("set-cookie"))
    finally:
        get_settings.cache_clear()


def test_state_changing_requests_need_the_csrf_token(client, db) -> None:
    register_university(client, "ck-c")
    client.cookies.clear()
    _cookie_login(client, email_for("ck-c"))
    body = {"email": "new@ck-c.example.com", "role": "viewer"}
    missing = client.post("/staff/invitations", headers=UNI, json=body)
    assert missing.status_code == 403 and "CSRF" in missing.json()["detail"]
    wrong = client.post("/staff/invitations", headers={**UNI, "X-CSRF-Token": "forged"}, json=body)
    assert wrong.status_code == 403
    ok = client.post("/staff/invitations", headers={**UNI, **_csrf(client)}, json=body)
    assert ok.status_code == 201, ok.text
    assert client.get("/staff", headers=UNI).status_code == 200  # reads need no CSRF token


def test_logout_clears_the_cookie_and_revokes_the_session(client, db) -> None:
    register_university(client, "ck-d")
    client.cookies.clear()
    _cookie_login(client, email_for("ck-d"))
    stolen = client.cookies.get("cbm_session_university")
    assert client.post("/auth/logout", headers={**UNI, **_csrf(client)}).status_code == 204
    assert client.cookies.get("cbm_session_university") is None
    # Even a copy of the old cookie no longer works.
    other = TestClient(app)
    other.cookies.set("cbm_session_university", stolen)
    assert other.get("/auth/me").status_code == 401


def test_admin_and_university_sessions_stay_separate(client, db) -> None:
    register_university(client, "ck-e")
    create_first_platform_admin(db, "root@example.com", DEFAULT_PASSWORD)
    client.cookies.clear()
    _cookie_login(client, email_for("ck-e"))
    _cookie_login(client, "root@example.com", scope="admin")
    assert client.get("/auth/me", headers=UNI).json()["email"] == email_for("ck-e")
    assert client.get("/auth/me", headers={"X-CBM-Session": "admin"}).json()["is_platform_admin"] is True
    assert client.get("/auth/me").status_code == 401  # ambiguous without the header
    assert client.get("/auth/me", headers={"X-CBM-Session": "root"}).status_code == 400


def test_bearer_tokens_still_work_and_need_no_csrf(client, db) -> None:
    token = register_university(client, "ck-f")
    assert client.post("/staff/invitations", headers=auth_headers(token), json={"email": "b@ck-f.example.com", "role": "editor"}).status_code == 201


def test_invitation_acceptance_can_start_a_cookie_session(client, db) -> None:
    from urllib.parse import parse_qs, urlparse

    owner = register_university(client, "ck-g")
    link = client.post("/staff/invitations", headers=auth_headers(owner), json={"email": "c@ck-g.example.com", "role": "viewer"}).json()["invite_url"]
    token = parse_qs(urlparse(link).query)["token"][0]
    client.cookies.clear()
    accepted = client.post("/invitations/accept", headers=UNI, json={"token": token, "password": "A-long-enough-password-1"})
    assert accepted.json()["token_type"] == "cookie"
    assert client.get("/auth/me", headers=UNI).json()["role"] == "viewer"


@pytest.mark.parametrize(
    ("origin", "expected"),
    [
        ("https://books.example.edu", True),  # a real deployment always uses Secure cookies
        ("http://books.example.edu", True),
        ("http://localhost:3001", False),  # a local http install could not keep Secure cookies on a LAN address
        ("http://192.168.1.20:3001", False),
    ],
)
def test_secure_cookie_default_in_production(monkeypatch, origin: str, expected: bool) -> None:
    from app import session_cookies
    from app.config import get_settings

    monkeypatch.setenv("APP_ENVIRONMENT", "production")
    monkeypatch.setenv("JWT_SECRET", "a-production-secret-that-is-long-enough-1234567890")
    monkeypatch.setenv("FRONTEND_ORIGIN", origin)
    monkeypatch.delenv("SESSION_COOKIE_SECURE", raising=False)
    get_settings.cache_clear()
    try:
        assert session_cookies._secure() is expected
    finally:
        get_settings.cache_clear()
