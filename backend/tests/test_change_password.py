"""Changing the password from Settings (POST /auth/change-password)."""

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditEvent
from factories import DEFAULT_PASSWORD, auth_headers, email_for, login, register_university

NEW_PASSWORD = "A-brand-new-passphrase-2027"
UNI = {"X-CBM-Session": "university"}


def _change(client: TestClient, token: str, current: str, new: str):
    return client.post(
        "/auth/change-password",
        headers=auth_headers(token),
        json={"current_password": current, "new_password": new},
    )


def test_change_password_signs_out_other_devices_and_keeps_this_one(client: TestClient, db: Session) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    this_device = login(client, email)
    other_device = login(client, email)

    changed = _change(client, this_device, DEFAULT_PASSWORD, NEW_PASSWORD)
    assert changed.status_code == 200, changed.text
    fresh = changed.json()["access_token"]

    assert client.get("/auth/me", headers=auth_headers(other_device)).status_code == 401
    assert client.get("/auth/me", headers=auth_headers(fresh)).status_code == 200
    assert client.post("/auth/login", json={"email": email, "password": DEFAULT_PASSWORD}).status_code == 401
    assert login(client, email, NEW_PASSWORD)
    assert db.scalar(select(AuditEvent).where(AuditEvent.action == "auth.password_changed")) is not None


def test_change_password_keeps_a_cookie_session_signed_in(client: TestClient) -> None:
    register_university(client, "alpha")
    client.cookies.clear()
    signed_in = client.post("/auth/login", headers=UNI, json={"email": email_for("alpha"), "password": DEFAULT_PASSWORD})
    assert signed_in.status_code == 200
    csrf = client.cookies.get("cbm_csrf")
    changed = client.post(
        "/auth/change-password",
        headers={**UNI, "X-CSRF-Token": csrf},
        json={"current_password": DEFAULT_PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["token_type"] == "cookie"
    assert client.get("/auth/me", headers=UNI).status_code == 200


def test_change_password_errors_name_the_field(client: TestClient) -> None:
    token = register_university(client, "alpha")
    wrong = _change(client, token, "not-my-password-at-all", NEW_PASSWORD)
    assert wrong.status_code == 400
    assert wrong.json()["detail"]["field"] == "current_password"
    same = _change(client, token, DEFAULT_PASSWORD, DEFAULT_PASSWORD)
    assert same.status_code == 400
    assert same.json()["detail"]["field"] == "new_password"
    assert _change(client, token, DEFAULT_PASSWORD, "short").status_code == 422
    assert client.get("/auth/me", headers=auth_headers(token)).status_code == 200  # nothing changed


def test_change_password_needs_a_session_and_is_rate_limited(client: TestClient) -> None:
    assert client.post("/auth/change-password", json={"current_password": "x", "new_password": NEW_PASSWORD}).status_code == 401
    token = register_university(client, "alpha")
    for _ in range(5):
        assert _change(client, token, "a-wrong-password-guess", NEW_PASSWORD).status_code == 400
    assert _change(client, token, DEFAULT_PASSWORD, NEW_PASSWORD).status_code == 429
