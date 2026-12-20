"""Authorization and management behaviour for Platform Admin APIs."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.bootstrap_platform_admin import create_first_platform_admin
from app.models import AuditEvent, Membership, Role, University, User
from factories import (
    DEFAULT_PASSWORD,
    auth_headers,
    email_for,
    register_university,
    university_id_for,
)

ADMIN_PREFIX = "/platform-admin"
UNIVERSITIES = f"{ADMIN_PREFIX}/universities"
CONFERENCES = f"{ADMIN_PREFIX}/conferences"


@pytest.fixture()
def platform_admin_token(client: TestClient, db: Session) -> str:
    create_first_platform_admin(db, "platform-admin@example.com", DEFAULT_PASSWORD)
    response = client.post(
        "/auth/login",
        json={"email": "platform-admin@example.com", "password": DEFAULT_PASSWORD},
    )
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def test_management_apis_reject_unauthenticated_requests(client: TestClient) -> None:
    assert client.get(UNIVERSITIES).status_code == 401
    assert client.post(
        UNIVERSITIES,
        json={"name": "Sample University", "slug": "sample"},
    ).status_code == 401
    assert client.get(CONFERENCES).status_code == 401
    assert client.post(
        CONFERENCES,
        json={"university_id": "missing", "title": "Sample Conference", "year": 2026},
    ).status_code == 401


def test_university_users_cannot_access_global_management_apis(
    client: TestClient,
) -> None:
    user_token = register_university(client, "ordinary")
    headers = auth_headers(user_token)

    assert client.get(UNIVERSITIES, headers=headers).status_code == 403
    assert client.get(CONFERENCES, headers=headers).status_code == 403
    assert client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": "Unauthorized University", "slug": "unauthorized"},
    ).status_code == 403
    assert client.post(
        CONFERENCES,
        headers=headers,
        json={"university_id": "missing", "title": "Unauthorized", "year": 2026},
    ).status_code == 403


def test_platform_admin_can_create_list_retrieve_and_update_universities(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    headers = auth_headers(platform_admin_token)
    created = client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": "Sample University", "slug": "sample"},
    )

    assert created.status_code == 201, created.text
    university = created.json()
    assert university["name"] == "Sample University"
    assert university["is_active"] is True
    assert "password_hash" not in created.text
    assert "source_payload" not in created.text

    listed = client.get(UNIVERSITIES, headers=headers)
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [university["id"]]

    fetched = client.get(f"{UNIVERSITIES}/{university['id']}", headers=headers)
    assert fetched.status_code == 200
    assert fetched.json()["slug"] == "sample"

    updated = client.patch(
        f"{UNIVERSITIES}/{university['id']}",
        headers=headers,
        json={"name": "Updated University", "slug": "updated", "is_active": False},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Updated University"
    assert updated.json()["slug"] == "updated"
    assert updated.json()["is_active"] is False

    actions = set(
        db.scalars(
            select(AuditEvent.action).where(AuditEvent.university_id == university["id"])
        )
    )
    assert "platform_admin.university.create" in actions
    assert "platform_admin.university.update" in actions


def test_platform_admin_can_create_a_university_owner_account(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    email = email_for("provisioned")
    openapi = client.get("/openapi.json").json()
    operation = openapi["paths"][UNIVERSITIES]["post"]
    request_schema = operation["requestBody"]["content"]["application/json"]["schema"]
    schema_name = request_schema["$ref"].rsplit("/", maxsplit=1)[-1]
    create_fields = openapi["components"]["schemas"][schema_name]["properties"]
    assert {"owner_email", "owner_password"} <= create_fields.keys()

    response = client.post(
        UNIVERSITIES,
        headers=auth_headers(platform_admin_token),
        json={
            "name": "Provisioned University",
            "slug": "provisioned",
            "owner_email": email,
            "owner_password": DEFAULT_PASSWORD,
        },
    )

    assert response.status_code == 201, response.text
    university = db.scalar(select(University).where(University.slug == "provisioned"))
    user = db.scalar(select(User).where(User.email == email))
    assert university is not None and user is not None
    assert user.password_hash != DEFAULT_PASSWORD
    assert user.password_hash.startswith("$2b$")
    membership = db.scalar(select(Membership).where(Membership.user_id == user.id))
    assert membership is not None
    assert membership.university_id == university.id
    assert membership.role == Role.OWNER.value
    assert "password_hash" not in response.text
    assert DEFAULT_PASSWORD not in response.text

    login_response = client.post(
        "/auth/login",
        json={"email": email, "password": DEFAULT_PASSWORD},
    )
    assert login_response.status_code == 200, login_response.text
    identity = client.get(
        "/auth/me",
        headers=auth_headers(login_response.json()["access_token"]),
    )
    assert identity.status_code == 200
    assert identity.json()["university_id"] == university.id
    assert identity.json()["role"] == Role.OWNER.value
    assert "password" not in identity.text


def test_university_create_rejects_unrelated_extra_fields(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    response = client.post(
        UNIVERSITIES,
        headers=auth_headers(platform_admin_token),
        json={
            "name": "Strict University",
            "slug": "strict-university",
            "owner_email": email_for("strict-university"),
            "owner_password": DEFAULT_PASSWORD,
            "unexpected": "not permitted",
        },
    )

    assert response.status_code == 422
    assert db.scalar(
        select(University.id).where(University.slug == "strict-university")
    ) is None
    assert db.scalar(
        select(User.id).where(User.email == email_for("strict-university"))
    ) is None


def test_duplicate_owner_email_does_not_create_a_university(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    headers = auth_headers(platform_admin_token)
    original = client.post(
        UNIVERSITIES,
        headers=headers,
        json={
            "name": "Original University",
            "slug": "original",
            "owner_email": "Owner@Example.com",
            "owner_password": DEFAULT_PASSWORD,
        },
    )
    assert original.status_code == 201, original.text

    duplicate = client.post(
        UNIVERSITIES,
        headers=headers,
        json={
            "name": "Duplicate University",
            "slug": "duplicate",
            "owner_email": "owner@example.com",
            "owner_password": DEFAULT_PASSWORD,
        },
    )

    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "User email already exists"
    assert db.scalar(select(University.id).where(University.slug == "duplicate")) is None
    assert db.scalar(select(User.id).where(User.email == "owner@example.com")) is not None
    assert db.scalar(select(Membership.id).join(User).where(User.email == "owner@example.com")) is not None


def test_platform_admin_can_create_a_university_without_owner_credentials(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    response = client.post(
        UNIVERSITIES,
        headers=auth_headers(platform_admin_token),
        json={"name": "Without Owner", "slug": "without-owner"},
    )

    assert response.status_code == 201, response.text
    assert db.scalar(select(Membership.id)) is None
    assert db.scalar(select(User.id).where(User.email == "owner@without-owner.example.com")) is None


@pytest.mark.parametrize(
    "credentials",
    [
        {"owner_email": "owner@incomplete.example.com"},
        {"owner_password": DEFAULT_PASSWORD},
    ],
)
def test_owner_credentials_must_be_provided_together(
    client: TestClient,
    platform_admin_token: str,
    credentials: dict[str, str],
) -> None:
    response = client.post(
        UNIVERSITIES,
        headers=auth_headers(platform_admin_token),
        json={
            "name": "Incomplete Owner",
            "slug": "incomplete-owner",
            **credentials,
        },
    )

    assert response.status_code == 422
    assert "provided together" in response.text
    if "owner_password" in credentials:
        assert credentials["owner_password"] not in response.text


def test_invalid_temporary_password_is_not_echoed(
    client: TestClient,
    platform_admin_token: str,
) -> None:
    password = "secretword"
    response = client.post(
        UNIVERSITIES,
        headers=auth_headers(platform_admin_token),
        json={
            "name": "Invalid Password University",
            "slug": "invalid-password",
            "owner_email": "owner@invalid-password.example.com",
            "owner_password": password,
        },
    )

    assert response.status_code == 422
    assert "owner_password" in response.text
    assert password not in response.text


def test_university_validation_duplicate_conflicts_and_missing_ids(
    client: TestClient,
    platform_admin_token: str,
) -> None:
    headers = auth_headers(platform_admin_token)
    first = client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": "First University", "slug": "first"},
    )
    second = client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": "Second University", "slug": "second"},
    )
    first_id = first.json()["id"]
    second_id = second.json()["id"]

    assert client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": "Duplicate University", "slug": "first"},
    ).status_code == 409
    assert client.post(
        UNIVERSITIES,
        headers=headers,
        json={"name": " ", "slug": "invalid slug"},
    ).status_code == 422
    assert client.patch(
        f"{UNIVERSITIES}/{first_id}",
        headers=headers,
        json={"slug": "second"},
    ).status_code == 409
    assert client.patch(
        f"{UNIVERSITIES}/{first_id}",
        headers=headers,
        json={},
    ).status_code == 422
    assert client.patch(
        f"{UNIVERSITIES}/{first_id}",
        headers=headers,
        json={"name": None},
    ).status_code == 422
    assert client.get(f"{UNIVERSITIES}/missing", headers=headers).status_code == 404
    assert second.status_code == 201
    assert second_id != first_id


def test_platform_admin_can_manage_conferences_across_universities(
    client: TestClient,
    db: Session,
    platform_admin_token: str,
) -> None:
    alpha_token = register_university(client, "alpha")
    beta_token = register_university(client, "beta")
    alpha_id = university_id_for(client, alpha_token)
    beta_id = university_id_for(client, beta_token)
    admin_headers = auth_headers(platform_admin_token)

    created = client.post(
        CONFERENCES,
        headers=admin_headers,
        json={
            "university_id": alpha_id,
            "title": "Platform Conference",
            "year": 2027,
            "source_system": "directory",
            "source_external_id": "conf-27",
        },
    )
    assert created.status_code == 201, created.text
    conference = created.json()
    assert conference["is_active"] is True
    assert "source_payload" not in created.text
    conference_id = conference["id"]
    assert client.patch(
        f"{CONFERENCES}/{conference_id}",
        headers=auth_headers(alpha_token),
        json={"title": "Unauthorized update"},
    ).status_code == 403

    all_conferences = client.get(CONFERENCES, headers=admin_headers)
    alpha_conferences = client.get(
        CONFERENCES,
        headers=admin_headers,
        params={"university_id": alpha_id},
    )
    beta_conferences = client.get(
        CONFERENCES,
        headers=admin_headers,
        params={"university_id": beta_id},
    )
    assert [item["id"] for item in all_conferences.json()] == [conference_id]
    assert [item["id"] for item in alpha_conferences.json()] == [conference_id]
    assert beta_conferences.json() == []

    assert client.get(
        f"{CONFERENCES}/{conference_id}", headers=admin_headers
    ).status_code == 200
    alpha_before = client.get("/conferences", headers=auth_headers(alpha_token))
    beta_before = client.get("/conferences", headers=auth_headers(beta_token))
    assert alpha_before.json()[0]["id"] == conference_id
    assert beta_before.json() == []
    alpha_audit = client.get("/audit-events", headers=auth_headers(alpha_token)).json()
    assert any(
        event["entity_id"] == conference_id
        and event["action"] == "platform_admin.conference.create"
        for event in alpha_audit
    )

    updated = client.patch(
        f"{CONFERENCES}/{conference_id}",
        headers=admin_headers,
        json={"university_id": beta_id, "title": "Reassigned Conference"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["university_id"] == beta_id
    assert updated.json()["title"] == "Reassigned Conference"
    assert client.get("/conferences", headers=auth_headers(alpha_token)).json() == []
    beta_after = client.get("/conferences", headers=auth_headers(beta_token))
    assert [item["id"] for item in beta_after.json()] == [conference_id]
    assert client.get(
        f"/conferences/{conference_id}", headers=auth_headers(alpha_token)
    ).status_code == 404
    alpha_audit_after_move = client.get(
        "/audit-events", headers=auth_headers(alpha_token)
    ).json()
    beta_audit_after_move = client.get(
        "/audit-events", headers=auth_headers(beta_token)
    ).json()
    assert any(
        event["entity_id"] == conference_id
        and event["action"] == "platform_admin.conference.update"
        for event in alpha_audit_after_move
    )
    assert any(
        event["entity_id"] == conference_id
        and event["action"] == "platform_admin.conference.update"
        for event in beta_audit_after_move
    )

    deactivated = client.patch(
        f"{CONFERENCES}/{conference_id}",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert deactivated.status_code == 200
    assert deactivated.json()["is_active"] is False
    assert client.get("/conferences", headers=auth_headers(beta_token)).json() == []
    assert client.get(
        f"/conferences/{conference_id}", headers=auth_headers(beta_token)
    ).status_code == 404
    assert client.get(f"{CONFERENCES}/{conference_id}", headers=admin_headers).json()[
        "is_active"
    ] is False

    conference_actions = set(
        db.scalars(
            select(AuditEvent.action).where(
                AuditEvent.entity_type == "conference",
                AuditEvent.entity_id == conference_id,
            )
        )
    )
    assert "platform_admin.conference.create" in conference_actions
    assert "platform_admin.conference.update" in conference_actions


def test_conference_validation_and_source_metadata_pair(
    client: TestClient,
    platform_admin_token: str,
) -> None:
    university_token = register_university(client, "conference-validation")
    university_id = university_id_for(client, university_token)
    headers = auth_headers(platform_admin_token)

    assert client.post(
        CONFERENCES,
        headers=headers,
        json={"university_id": "missing", "title": "Missing University", "year": 2026},
    ).status_code == 404
    assert client.post(
        CONFERENCES,
        headers=headers,
        json={
            "university_id": university_id,
            "title": "One source field",
            "year": 2026,
            "source_system": "directory",
        },
    ).status_code == 422
    assert client.post(
        CONFERENCES,
        headers=headers,
        json={"university_id": university_id, "title": "Bad year", "year": 999},
    ).status_code == 422
    assert client.post(
        CONFERENCES,
        headers=headers,
        json={
            "university_id": university_id,
            "title": "Injected metadata",
            "year": 2026,
            "source_payload": {"secret": "not-accepted"},
        },
    ).status_code == 422

    body = {
        "university_id": university_id,
        "title": "Manual Conference",
        "year": 2026,
    }
    created = client.post(CONFERENCES, headers=headers, json=body)
    assert created.status_code == 201, created.text
    conference_id = created.json()["id"]
    assert created.json()["source_system"] is None
    assert created.json()["source_external_id"] is None

    assert client.patch(
        f"{CONFERENCES}/{conference_id}",
        headers=headers,
        json={"source_system": "directory"},
    ).status_code == 422
    cleared = client.patch(
        f"{CONFERENCES}/{conference_id}",
        headers=headers,
        json={"source_system": None, "source_external_id": None},
    )
    assert cleared.status_code == 200
    source_record = client.post(
        CONFERENCES,
        headers=headers,
        json={
            "university_id": university_id,
            "title": "Source-linked Conference",
            "year": 2026,
            "source_system": "directory",
            "source_external_id": "record-1",
        },
    )
    assert source_record.status_code == 201
    assert client.post(
        CONFERENCES,
        headers=headers,
        json={
            "university_id": university_id,
            "title": "Duplicate Source Record",
            "year": 2027,
            "source_system": "directory",
            "source_external_id": "record-1",
        },
    ).status_code == 409
    assert client.get(f"{CONFERENCES}/missing", headers=headers).status_code == 404


def test_deactivating_a_university_blocks_its_members(
    client: TestClient,
    platform_admin_token: str,
) -> None:
    owner_token = register_university(client, "deactivate-me")
    university_id = university_id_for(client, owner_token)

    response = client.patch(
        f"{UNIVERSITIES}/{university_id}",
        headers=auth_headers(platform_admin_token),
        json={"is_active": False},
    )
    assert response.status_code == 200

    assert client.get("/auth/me", headers=auth_headers(owner_token)).status_code == 403
    assert client.get("/conferences", headers=auth_headers(owner_token)).status_code == 403
    assert client.get(UNIVERSITIES, headers=auth_headers(platform_admin_token)).status_code == 200
