"""Login rate limiting and the password reset flow."""

import re
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AuditEvent, PasswordResetToken, User
from factories import DEFAULT_PASSWORD, add_member, email_for, login, register_university, university_id_for

from app.models import Role

NEW_PASSWORD = "A-Brand-New-Passphrase-2026"


def _bad_login(client: TestClient, email: str):
    return client.post("/auth/login", json={"email": email, "password": "definitely-wrong-password"})


@pytest.fixture()
def sent_emails(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, str]]:
    """Capture outgoing email instead of sending it."""
    outbox: list[tuple[str, str, str]] = []
    monkeypatch.setattr("app.password_reset.send_email", lambda to, subject, body: outbox.append((to, subject, body)) or True)
    return outbox


def _token_from(outbox: list[tuple[str, str, str]]) -> str:
    match = re.search(r"token=([A-Za-z0-9_-]+)", outbox[-1][2])
    assert match, outbox[-1][2]
    return match.group(1)


# ---------------------------------------------------------------- rate limiting


def test_login_locks_after_repeated_failures_even_for_the_right_password(client: TestClient) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    for _ in range(5):
        assert _bad_login(client, email).status_code == 401

    locked = _bad_login(client, email)
    assert locked.status_code == 429
    assert int(locked.headers["Retry-After"]) > 0

    still_locked = client.post("/auth/login", json={"email": email, "password": DEFAULT_PASSWORD})
    assert still_locked.status_code == 429


def test_a_successful_login_clears_the_failure_count(client: TestClient) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    for _ in range(4):
        assert _bad_login(client, email).status_code == 401
    assert login(client, email)  # succeeds and resets the counter
    for _ in range(4):
        assert _bad_login(client, email).status_code == 401
    assert client.post("/auth/login", json={"email": email, "password": DEFAULT_PASSWORD}).status_code == 200


def test_the_lock_applies_to_one_account_only(client: TestClient, db: Session) -> None:
    token = register_university(client, "alpha")
    add_member(db, university_id=university_id_for(client, token), slug="alpha", role=Role.EDITOR, local="editor")
    for _ in range(5):
        _bad_login(client, email_for("alpha"))
    assert _bad_login(client, email_for("alpha")).status_code == 429
    assert login(client, email_for("alpha", "editor"))


def test_unknown_emails_are_limited_too(client: TestClient) -> None:
    ghost = "nobody@example.com"
    for _ in range(5):
        assert _bad_login(client, ghost).status_code == 401
    assert _bad_login(client, ghost).status_code == 429


def test_sign_in_errors_name_the_wrong_field(client: TestClient, db: Session) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")

    wrong_password = _bad_login(client, email)
    assert wrong_password.status_code == 401
    assert wrong_password.json()["detail"]["field"] == "password"
    assert "Wrong password" in wrong_password.json()["detail"]["message"]

    unknown = client.post("/auth/login", json={"email": "nobody@example.com", "password": DEFAULT_PASSWORD})
    assert unknown.status_code == 401
    assert unknown.json()["detail"]["field"] == "email"
    assert "No account uses this email" in unknown.json()["detail"]["message"]

    user = db.scalar(select(User).where(User.email == email))
    user.is_active = False
    db.commit()
    turned_off = client.post("/auth/login", json={"email": email, "password": DEFAULT_PASSWORD})
    assert turned_off.status_code == 401
    assert turned_off.json()["detail"]["field"] == "email"
    assert "turned off" in turned_off.json()["detail"]["message"]
    # A wrong password on a turned-off account says only that the password is wrong.
    assert _bad_login(client, email).json()["detail"]["field"] == "password"


def test_sign_in_errors_can_be_one_generic_answer(client: TestClient, monkeypatch) -> None:
    from app.config import get_settings

    register_university(client, "alpha")
    monkeypatch.setenv("LOGIN_SEPARATE_ERRORS", "false")
    get_settings.cache_clear()
    try:
        wrong_password = _bad_login(client, email_for("alpha"))
        unknown = client.post("/auth/login", json={"email": "nobody@example.com", "password": DEFAULT_PASSWORD})
    finally:
        get_settings.cache_clear()
    assert wrong_password.status_code == unknown.status_code == 401
    assert wrong_password.json() == unknown.json() == {"detail": "Invalid email or password"}


# ---------------------------------------------------------------- password reset


def test_forgot_password_answers_the_same_for_known_and_unknown_addresses(
    client: TestClient, db: Session, sent_emails: list
) -> None:
    register_university(client, "alpha")
    known = client.post("/auth/forgot-password", json={"email": email_for("alpha")})
    unknown = client.post("/auth/forgot-password", json={"email": "nobody@example.com"})

    assert known.status_code == unknown.status_code == 202
    assert known.json() == unknown.json()
    assert len(sent_emails) == 1  # only the real account received a link
    assert db.scalar(select(func.count()).select_from(PasswordResetToken)) == 1


def test_the_database_stores_only_a_hash_of_the_token(client: TestClient, db: Session, sent_emails: list) -> None:
    register_university(client, "alpha")
    client.post("/auth/forgot-password", json={"email": email_for("alpha")})
    token = _token_from(sent_emails)
    stored = db.scalar(select(PasswordResetToken))

    assert stored is not None
    assert token != stored.token_hash
    assert token not in stored.token_hash
    assert len(stored.token_hash) == 64


def test_reset_changes_the_password_and_the_link_works_once(client: TestClient, db: Session, sent_emails: list) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    client.post("/auth/forgot-password", json={"email": email})
    token = _token_from(sent_emails)

    done = client.post("/auth/reset-password", json={"token": token, "password": NEW_PASSWORD})
    assert done.status_code == 200, done.text

    assert client.post("/auth/login", json={"email": email, "password": DEFAULT_PASSWORD}).status_code == 401
    assert login(client, email, NEW_PASSWORD)

    again = client.post("/auth/reset-password", json={"token": token, "password": "Another-Passphrase-2027"})
    assert again.status_code == 400
    event = db.scalar(select(AuditEvent).where(AuditEvent.action == "auth.password_reset"))
    assert event is not None


def test_an_expired_link_is_rejected(client: TestClient, db: Session, sent_emails: list) -> None:
    register_university(client, "alpha")
    client.post("/auth/forgot-password", json={"email": email_for("alpha")})
    token = _token_from(sent_emails)
    record = db.scalar(select(PasswordResetToken))
    record.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()

    response = client.post("/auth/reset-password", json={"token": token, "password": NEW_PASSWORD})
    assert response.status_code == 400


def test_asking_again_voids_the_earlier_link(client: TestClient, sent_emails: list) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    client.post("/auth/forgot-password", json={"email": email})
    first = _token_from(sent_emails)
    client.post("/auth/forgot-password", json={"email": email})
    second = _token_from(sent_emails)

    assert first != second
    assert client.post("/auth/reset-password", json={"token": first, "password": NEW_PASSWORD}).status_code == 400
    assert client.post("/auth/reset-password", json={"token": second, "password": NEW_PASSWORD}).status_code == 200


def test_an_unknown_token_and_a_weak_password_are_rejected(client: TestClient, sent_emails: list) -> None:
    register_university(client, "alpha")
    assert client.post("/auth/reset-password", json={"token": "x" * 43, "password": NEW_PASSWORD}).status_code == 400
    client.post("/auth/forgot-password", json={"email": email_for("alpha")})
    token = _token_from(sent_emails)
    assert client.post("/auth/reset-password", json={"token": token, "password": "short"}).status_code == 422


def test_forgot_password_is_rate_limited_per_address(client: TestClient, sent_emails: list) -> None:
    register_university(client, "alpha")
    for _ in range(5):
        assert client.post("/auth/forgot-password", json={"email": email_for("alpha")}).status_code == 202
    blocked = client.post("/auth/forgot-password", json={"email": email_for("alpha")})
    assert blocked.status_code == 429
    assert len(sent_emails) == 5


# ---------------------------------------------------------------- session revocation


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_logout_revokes_only_that_token(client: TestClient) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    first = login(client, email)
    second = login(client, email)
    assert client.get("/auth/me", headers=_auth(first)).status_code == 200

    assert client.post("/auth/logout", headers=_auth(first)).status_code == 204

    assert client.get("/auth/me", headers=_auth(first)).status_code == 401
    assert client.get("/auth/me", headers=_auth(second)).status_code == 200  # another device stays signed in


def test_logout_all_signs_out_every_device(client: TestClient) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    first = login(client, email)
    second = login(client, email)

    assert client.post("/auth/logout-all", headers=_auth(first)).status_code == 204

    assert client.get("/auth/me", headers=_auth(first)).status_code == 401
    assert client.get("/auth/me", headers=_auth(second)).status_code == 401
    assert client.get("/auth/me", headers=_auth(login(client, email))).status_code == 200  # a new sign-in works


def test_password_reset_signs_out_existing_sessions(client: TestClient, sent_emails: list) -> None:
    register_university(client, "alpha")
    email = email_for("alpha")
    old_session = login(client, email)
    client.post("/auth/forgot-password", json={"email": email})
    client.post("/auth/reset-password", json={"token": _token_from(sent_emails), "password": NEW_PASSWORD})

    assert client.get("/auth/me", headers=_auth(old_session)).status_code == 401
    assert client.get("/auth/me", headers=_auth(login(client, email, NEW_PASSWORD))).status_code == 200


def test_logout_needs_a_valid_token(client: TestClient) -> None:
    assert client.post("/auth/logout").status_code == 401
    assert client.post("/auth/logout", headers=_auth("not-a-token")).status_code == 401


def test_a_token_without_the_new_claims_still_works_until_the_version_changes(client: TestClient, db: Session) -> None:
    """Tokens issued before this feature carry no ``ver`` claim; they count as version 0."""
    import jwt

    from app.config import get_settings

    token = register_university(client, "alpha")
    user = db.scalar(select(User).where(User.email == email_for("alpha")))
    settings = get_settings()
    legacy = jwt.encode(
        {"sub": user.id, "exp": datetime.now(UTC) + timedelta(minutes=5)}, settings.jwt_secret, algorithm=settings.jwt_algorithm
    )
    assert client.get("/auth/me", headers=_auth(legacy)).status_code == 200
    user.token_version = 1
    db.commit()
    assert client.get("/auth/me", headers=_auth(legacy)).status_code == 401
    assert token
