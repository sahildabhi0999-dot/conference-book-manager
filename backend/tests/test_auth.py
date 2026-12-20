"""Registration, login and bearer-token behaviour."""

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import AuditEvent, Membership, Role, University, User
from factories import (
    DEFAULT_PASSWORD,
    auth_headers,
    email_for,
    login,
    register_university,
    university_id_for,
)

SHORT_PASSWORD = "too-short"


def _expired_token(user_id: str) -> str:
    settings = get_settings()
    claims = {"sub": user_id, "exp": datetime.now(UTC) - timedelta(minutes=1)}
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def test_register_creates_university_owner_membership_and_audit_event(
    client: TestClient, db: Session
) -> None:
    response = client.post(
        "/auth/register",
        json={
            "university_name": "University of Alpha",
            "university_slug": "alpha",
            "email": email_for("alpha"),
            "password": DEFAULT_PASSWORD,
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()["token_type"] == "bearer"
    assert response.json()["access_token"]

    university = db.scalar(select(University).where(University.slug == "alpha"))
    user = db.scalar(select(User).where(User.email == email_for("alpha")))
    assert university is not None and user is not None

    membership = db.scalar(select(Membership).where(Membership.user_id == user.id))
    assert membership is not None
    assert membership.university_id == university.id
    assert membership.role == Role.OWNER.value

    event = db.scalar(select(AuditEvent).where(AuditEvent.university_id == university.id))
    assert event is not None
    assert event.action == "university.bootstrap"


@pytest.mark.parametrize(
    ("app_environment", "registration_enabled"),
    [("production", True), ("development", False)],
)
def test_register_is_disabled_without_development_opt_in(
    client: TestClient,
    db: Session,
    monkeypatch: pytest.MonkeyPatch,
    app_environment: str,
    registration_enabled: bool,
) -> None:
    from app.main import settings

    monkeypatch.setattr(settings, "app_environment", app_environment)
    monkeypatch.setattr(settings, "public_registration_enabled", registration_enabled)
    response = client.post(
        "/auth/register",
        json={
            "university_name": "University of Alpha",
            "university_slug": "alpha",
            "email": email_for("alpha"),
            "password": DEFAULT_PASSWORD,
        },
    )

    assert response.status_code == 403
    assert db.scalar(select(University.id)) is None


def test_registered_password_is_never_stored_in_plaintext(client: TestClient, db: Session) -> None:
    register_university(client, "alpha")

    user = db.scalar(select(User).where(User.email == email_for("alpha")))
    assert user is not None
    assert user.password_hash != DEFAULT_PASSWORD
    assert user.password_hash.startswith("$2b$")


def test_register_rejects_duplicate_email(client: TestClient) -> None:
    register_university(client, "alpha")

    response = client.post(
        "/auth/register",
        json={
            "university_name": "Another University",
            "university_slug": "beta",
            "email": email_for("alpha"),
            "password": DEFAULT_PASSWORD,
        },
    )

    assert response.status_code == 409


def test_register_rejects_duplicate_university_slug(client: TestClient) -> None:
    register_university(client, "alpha")

    response = client.post(
        "/auth/register",
        json={
            "university_name": "Alpha Again",
            "university_slug": "alpha",
            "email": email_for("gamma"),
            "password": DEFAULT_PASSWORD,
        },
    )

    assert response.status_code == 409


def test_registration_cannot_set_platform_admin_fields(
    client: TestClient, db: Session
) -> None:
    response = client.post(
        "/auth/register",
        json={
            "university_name": "University of Alpha",
            "university_slug": "alpha",
            "email": email_for("alpha"),
            "password": DEFAULT_PASSWORD,
            "is_platform_admin": True,
        },
    )

    assert response.status_code == 422
    assert db.scalar(select(User.id).where(User.email == email_for("alpha"))) is None


@pytest.mark.parametrize(
    ("field", "payload"),
    [
        ("password", {"password": SHORT_PASSWORD}),
        ("email", {"email": "not-an-email"}),
        ("email", {"email": "owner@example"}),
        # Reserved TLDs such as .test must be rejected by the validation layer.
        ("email", {"email": "owner@alpha.test"}),
        ("university_slug", {"university_slug": "Not A Slug"}),
        ("university_name", {"university_name": "A"}),
    ],
)
def test_register_validates_input(
    client: TestClient, field: str, payload: dict[str, str]
) -> None:
    body = {
        "university_name": "University of Alpha",
        "university_slug": "alpha",
        "email": email_for("alpha"),
        "password": DEFAULT_PASSWORD,
    }
    body.update(payload)

    response = client.post("/auth/register", json=body)

    assert response.status_code == 422, response.text
    assert field in response.text


def test_login_returns_a_token_for_correct_credentials(client: TestClient) -> None:
    register_university(client, "alpha")

    response = client.post(
        "/auth/login",
        json={"email": email_for("alpha"), "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 200
    assert response.json()["access_token"]


def test_login_is_case_insensitive_about_the_email(client: TestClient) -> None:
    register_university(client, "alpha")

    response = client.post(
        "/auth/login",
        json={"email": email_for("alpha").upper(), "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 200


@pytest.mark.parametrize(
    "payload",
    [
        {"email": email_for("alpha"), "password": "wrong-password-entirely"},
        {"email": "nobody@alpha.example.com", "password": DEFAULT_PASSWORD},
    ],
)
def test_login_rejects_bad_credentials(client: TestClient, payload: dict[str, str]) -> None:
    register_university(client, "alpha")

    assert client.post("/auth/login", json=payload).status_code == 401


def test_login_rejects_inactive_user(client: TestClient, db: Session) -> None:
    register_university(client, "alpha")
    user = db.scalar(select(User).where(User.email == email_for("alpha")))
    assert user is not None
    user.is_active = False
    db.commit()

    response = client.post(
        "/auth/login",
        json={"email": email_for("alpha"), "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 401


def test_inactive_university_rejects_login_and_existing_access(
    client: TestClient, db: Session
) -> None:
    token = register_university(client, "inactive")
    user_id = client.get("/auth/me", headers=auth_headers(token)).json()["user_id"]
    user = db.get(User, user_id)
    assert user is not None
    university = db.scalar(select(University).join(Membership).where(Membership.user_id == user_id))
    assert university is not None
    university.is_active = False
    db.commit()

    login_response = client.post(
        "/auth/login",
        json={"email": email_for("inactive"), "password": DEFAULT_PASSWORD},
    )
    assert login_response.status_code == 403
    assert login_response.json()["detail"] == "Active university membership required"
    assert client.get("/conferences", headers=auth_headers(token)).status_code == 403


def test_login_rejects_user_without_a_membership(client: TestClient, db: Session) -> None:
    from app.security import hash_password

    orphan = User(email="orphan@alpha.example.com", password_hash=hash_password(DEFAULT_PASSWORD))
    db.add(orphan)
    db.commit()

    response = client.post(
        "/auth/login",
        json={"email": orphan.email, "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 403


def test_login_allows_a_platform_admin_without_a_membership(
    client: TestClient, db: Session
) -> None:
    from app.security import hash_password

    admin = User(
        email="platform-admin@example.com",
        password_hash=hash_password(DEFAULT_PASSWORD),
        is_platform_admin=True,
    )
    db.add(admin)
    db.commit()

    response = client.post(
        "/auth/login",
        json={"email": admin.email, "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 200
    assert response.json()["access_token"]
    me_response = client.get("/auth/me", headers=auth_headers(response.json()["access_token"]))
    assert me_response.status_code == 200
    assert me_response.json() == {
        "user_id": admin.id,
        "email": admin.email,
        "is_platform_admin": True,
        "university_id": None,
        "role": None,
        "university_name": None,
        "organization_code": None,
    }
    assert "password_hash" not in me_response.text


def test_me_returns_identity_and_role(client: TestClient) -> None:
    token = register_university(client, "alpha")

    response = client.get("/auth/me", headers=auth_headers(token))

    assert response.status_code == 200
    body = response.json()
    assert body["email"] == email_for("alpha")
    assert body["is_platform_admin"] is False
    assert body["role"] == Role.OWNER.value
    assert body["university_id"] == university_id_for(client, token)
    # The workspace sidebar shows the university's name, so it comes with the identity.
    assert body["university_name"] == "University of Alpha"
    assert "password" not in response.text


def test_me_rejects_users_with_ambiguous_multiple_memberships(
    client: TestClient, db: Session
) -> None:
    first_token = register_university(client, "alpha")
    second_token = register_university(client, "beta")
    first_identity = client.get("/auth/me", headers=auth_headers(first_token)).json()
    second_identity = client.get("/auth/me", headers=auth_headers(second_token)).json()
    user = db.get(User, first_identity["user_id"])
    assert user is not None
    db.add(
        Membership(
            university_id=second_identity["university_id"],
            user_id=user.id,
            role=Role.VIEWER.value,
        )
    )
    db.commit()

    response = client.get("/auth/me", headers=auth_headers(first_token))

    assert response.status_code == 403
    assert client.get("/conferences", headers=auth_headers(first_token)).status_code == 403


@pytest.mark.parametrize("header", [{}, {"Authorization": "Bearer"}, {"Authorization": "Bearer nope"}, {"Authorization": "Basic abc"}])
def test_me_rejects_missing_or_malformed_credentials(
    client: TestClient, header: dict[str, str]
) -> None:
    assert client.get("/auth/me", headers=header).status_code in {401, 403}


def test_me_rejects_an_expired_token(client: TestClient, db: Session) -> None:
    token = register_university(client, "alpha")
    user_id = client.get("/auth/me", headers=auth_headers(token)).json()["user_id"]

    response = client.get("/auth/me", headers=auth_headers(_expired_token(user_id)))

    assert response.status_code == 401
    assert client.get(
        "/conferences",
        headers=auth_headers(_expired_token(user_id)),
    ).status_code == 401


def test_me_rejects_a_token_signed_with_the_wrong_secret(client: TestClient) -> None:
    register_university(client, "alpha")
    forged = jwt.encode({"sub": "someone"}, "attacker-secret", algorithm="HS256")

    assert client.get("/auth/me", headers=auth_headers(forged)).status_code == 401


def test_me_rejects_a_token_for_an_unknown_user(client: TestClient) -> None:
    register_university(client, "alpha")
    settings = get_settings()
    claims = {"sub": "00000000-0000-0000-0000-000000000000"}
    unknown = jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)

    assert client.get("/auth/me", headers=auth_headers(unknown)).status_code == 401


def test_login_token_is_usable(client: TestClient) -> None:
    register_university(client, "alpha")

    token = login(client, email_for("alpha"))

    assert client.get("/auth/me", headers=auth_headers(token)).status_code == 200
