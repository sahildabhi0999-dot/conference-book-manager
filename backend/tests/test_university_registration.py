"""University registration requests and the Platform Admin approve/reject workflow."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import university_registration
from app.bootstrap_platform_admin import create_first_platform_admin
from app.models import (
    AuditEvent,
    Membership,
    Role,
    University,
    UniversityRegistrationRequest,
    User,
)
from factories import DEFAULT_PASSWORD, add_member, auth_headers, login, register_university

PUBLIC = "/university-registrations"
ADMIN = "/platform-admin/university-registrations"


@pytest.fixture(autouse=True)
def _fresh_rate_limiter() -> None:
    university_registration.reset_rate_limiter()


@pytest.fixture()
def admin_headers(client: TestClient, db: Session) -> dict[str, str]:
    create_first_platform_admin(db, "platform-admin@example.com", DEFAULT_PASSWORD)
    return auth_headers(login(client, "platform-admin@example.com"))


def _payload(**overrides: str) -> dict[str, str]:
    body = {
        "university_name": "University of Northfield",
        "contact_name": "Nora Field",
        "contact_email": "Nora@northfield.example.com",
        "password": DEFAULT_PASSWORD,
    }
    body.update(overrides)
    return body


def _only_request(db: Session) -> UniversityRegistrationRequest:
    return db.scalars(select(UniversityRegistrationRequest)).one()


def test_submission_creates_a_pending_request_and_no_account(client: TestClient, db: Session) -> None:
    response = client.post(PUBLIC, json=_payload())

    assert response.status_code == 202, response.text
    assert "password" not in response.text
    item = _only_request(db)
    assert item.status == "pending"
    assert item.contact_email == "nora@northfield.example.com"
    assert item.requested_slug == "university-of-northfield"
    assert item.password_hash != DEFAULT_PASSWORD
    assert db.scalars(select(University)).all() == []
    assert db.scalars(select(User)).all() == []


def test_pending_requester_cannot_sign_in(client: TestClient) -> None:
    client.post(PUBLIC, json=_payload())

    response = client.post(
        "/auth/login",
        json={"email": "nora@northfield.example.com", "password": DEFAULT_PASSWORD},
    )

    assert response.status_code == 401


@pytest.mark.parametrize(
    "overrides",
    [
        {"contact_email": "not-an-email"},
        {"password": "short"},
        {"university_name": " "},
        {"contact_name": "x"},
    ],
)
def test_submission_validates_input(client: TestClient, db: Session, overrides: dict[str, str]) -> None:
    response = client.post(PUBLIC, json=_payload(**overrides))

    assert response.status_code == 422
    assert db.scalars(select(UniversityRegistrationRequest)).all() == []


def test_submission_rejects_unknown_fields(client: TestClient) -> None:
    body = _payload()
    body["role"] = "owner"

    assert client.post(PUBLIC, json=body).status_code == 422


def test_duplicate_and_existing_emails_get_the_same_answer_without_new_rows(
    client: TestClient, db: Session
) -> None:
    first = client.post(PUBLIC, json=_payload())
    again = client.post(PUBLIC, json=_payload(contact_email="NORA@northfield.example.com"))
    register_university(client, "taken")
    existing = client.post(PUBLIC, json=_payload(contact_email="owner@taken.example.com"))

    assert first.status_code == again.status_code == existing.status_code == 202
    assert first.json() == again.json() == existing.json()
    assert len(db.scalars(select(UniversityRegistrationRequest)).all()) == 1


def test_public_endpoint_is_rate_limited(client: TestClient) -> None:
    for index in range(university_registration.RATE_LIMIT_MAX_REQUESTS):
        assert client.post(PUBLIC, json=_payload(contact_email=f"p{index}@northfield.example.com")).status_code == 202

    blocked = client.post(PUBLIC, json=_payload(contact_email="late@northfield.example.com"))

    assert blocked.status_code == 429


def test_admin_endpoints_require_a_platform_admin(client: TestClient, db: Session) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id
    owner_token = register_university(client, "alpha")

    assert client.get(ADMIN).status_code == 401
    assert client.post(f"{ADMIN}/{request_id}/approve").status_code == 401
    assert client.get(ADMIN, headers=auth_headers(owner_token)).status_code == 403
    assert client.post(f"{ADMIN}/{request_id}/approve", headers=auth_headers(owner_token)).status_code == 403
    assert client.post(
        f"{ADMIN}/{request_id}/reject", json={"reason": "No"}, headers=auth_headers(owner_token)
    ).status_code == 403
    assert _only_request(db).status == "pending"


def test_university_editor_cannot_use_admin_endpoints(client: TestClient, db: Session) -> None:
    token = register_university(client, "beta")
    me = client.get("/auth/me", headers=auth_headers(token)).json()
    add_member(db, university_id=me["university_id"], slug="beta", role=Role.EDITOR, local="editor")
    editor = auth_headers(login(client, "editor@beta.example.com"))

    assert client.get(ADMIN, headers=editor).status_code == 403


def test_admin_lists_requests_without_password_hash_and_can_filter(
    client: TestClient, admin_headers: dict[str, str]
) -> None:
    client.post(PUBLIC, json=_payload())

    listing = client.get(ADMIN, headers=admin_headers)
    filtered = client.get(f"{ADMIN}?status=approved", headers=admin_headers)

    assert listing.status_code == 200
    assert len(listing.json()) == 1
    assert "password" not in listing.text
    assert filtered.json() == []
    assert client.get(f"{ADMIN}?status=bogus", headers=admin_headers).status_code == 422


def test_approval_creates_university_owner_and_audit_event(
    client: TestClient, db: Session, admin_headers: dict[str, str]
) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id

    response = client.post(f"{ADMIN}/{request_id}/approve", headers=admin_headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "approved"
    assert body["university_id"] is not None
    assert body["reviewed_at"] is not None
    university = db.get(University, body["university_id"])
    assert university is not None and university.is_active
    assert university.slug == "university-of-northfield"
    membership = db.scalars(select(Membership).where(Membership.university_id == university.id)).one()
    assert membership.role == Role.OWNER.value
    events = db.scalars(
        select(AuditEvent).where(AuditEvent.action == "platform_admin.registration.approve")
    ).all()
    assert len(events) == 1
    assert events[0].university_id == university.id
    assert events[0].entity_id == request_id

    token = login(client, "nora@northfield.example.com")
    me = client.get("/auth/me", headers=auth_headers(token)).json()
    assert me["role"] == "owner"
    assert me["university_id"] == university.id


def test_approval_accepts_a_slug_override(client: TestClient, db: Session, admin_headers: dict[str, str]) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id

    response = client.post(
        f"{ADMIN}/{request_id}/approve", json={"slug": "northfield"}, headers=admin_headers
    )

    assert response.status_code == 200
    assert db.get(University, response.json()["university_id"]).slug == "northfield"


def test_approval_conflicts_leave_the_request_pending(
    client: TestClient, db: Session, admin_headers: dict[str, str]
) -> None:
    register_university(client, "university-of-northfield")
    client.post(PUBLIC, json=_payload())
    item = _only_request(db)

    clash = client.post(f"{ADMIN}/{item.id}/approve", headers=admin_headers)

    assert clash.status_code == 409
    db.refresh(item)
    assert item.status == "pending"
    assert item.university_id is None
    assert len(db.scalars(select(University)).all()) == 1

    retry = client.post(f"{ADMIN}/{item.id}/approve", json={"slug": "northfield-2"}, headers=admin_headers)
    assert retry.status_code == 200


def test_approval_rejects_an_email_registered_after_submission(
    client: TestClient, db: Session, admin_headers: dict[str, str]
) -> None:
    client.post(PUBLIC, json=_payload(contact_email="late@example.com"))
    request_id = _only_request(db).id
    register_university(client, "gamma", local="late")
    db.query(User).filter(User.email == "late@gamma.example.com").update({"email": "late@example.com"})
    db.commit()

    response = client.post(f"{ADMIN}/{request_id}/approve", json={"slug": "fresh-slug"}, headers=admin_headers)

    assert response.status_code == 409
    assert _only_request(db).status == "pending"


def test_rejection_records_reviewer_and_reason_without_creating_accounts(
    client: TestClient, db: Session, admin_headers: dict[str, str]
) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id

    response = client.post(
        f"{ADMIN}/{request_id}/reject", json={"reason": "Not a recognised institution"}, headers=admin_headers
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "rejected"
    assert body["decision_reason"] == "Not a recognised institution"
    assert body["reviewed_by_user_id"] is not None
    assert body["university_id"] is None
    assert db.scalars(select(University)).all() == []
    assert db.scalars(select(Membership)).all() == []
    assert client.post(
        "/auth/login", json={"email": "nora@northfield.example.com", "password": DEFAULT_PASSWORD}
    ).status_code == 401


def test_rejection_requires_a_reason(client: TestClient, db: Session, admin_headers: dict[str, str]) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id

    assert client.post(f"{ADMIN}/{request_id}/reject", json={}, headers=admin_headers).status_code == 422
    assert client.post(
        f"{ADMIN}/{request_id}/reject", json={"reason": "  "}, headers=admin_headers
    ).status_code == 422
    assert _only_request(db).status == "pending"


def test_decided_requests_cannot_be_decided_again(
    client: TestClient, db: Session, admin_headers: dict[str, str]
) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id
    client.post(f"{ADMIN}/{request_id}/reject", json={"reason": "Incomplete details"}, headers=admin_headers)

    assert client.post(f"{ADMIN}/{request_id}/approve", headers=admin_headers).status_code == 409
    assert client.post(
        f"{ADMIN}/{request_id}/reject", json={"reason": "Again"}, headers=admin_headers
    ).status_code == 409
    assert client.post(f"{ADMIN}/missing/approve", headers=admin_headers).status_code == 404


def test_rejected_requester_may_apply_again(client: TestClient, db: Session, admin_headers: dict[str, str]) -> None:
    client.post(PUBLIC, json=_payload())
    request_id = _only_request(db).id
    client.post(f"{ADMIN}/{request_id}/reject", json={"reason": "Incomplete details"}, headers=admin_headers)

    client.post(PUBLIC, json=_payload())

    assert len(db.scalars(select(UniversityRegistrationRequest)).all()) == 2


def test_slugify_produces_valid_slugs() -> None:
    assert university_registration.slugify("Université de Paris-Saclay!") == "universit-de-paris-saclay"
    assert university_registration.slugify("!!") == "university"
    assert len(university_registration.slugify("a" * 300)) <= 100
