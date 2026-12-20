"""Synthetic test data helpers.

Every value produced here is fabricated development data.

Email addresses use the ``example.com`` domain, which RFC 2606 reserves for documentation
and testing, and which email-validator accepts. Reserved *TLDs* such as ``.test`` or
``.invalid`` are rejected by email-validator on purpose, so they cannot be used to create
accounts even in tests.
"""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Conference, Membership, Role, User
from app.security import hash_password

DEFAULT_PASSWORD = "CorrectHorseBatteryStaple!"
RESERVED_TEST_DOMAIN = "example.com"
TEST_SOURCE_SYSTEM = "test-source"


def email_for(slug: str, local: str = "owner") -> str:
    """Build a synthetic, valid email address for university *slug*."""
    return f"{local}@{slug}.{RESERVED_TEST_DOMAIN}"


def register_university(client: TestClient, slug: str, *, local: str = "owner") -> str:
    """Create university *slug* with an owner account and return the owner's token."""
    response = client.post(
        "/auth/register",
        json={
            "university_name": f"University of {slug.title()}",
            "university_slug": slug,
            "email": email_for(slug, local),
            "password": DEFAULT_PASSWORD,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["access_token"]


def auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def university_id_for(client: TestClient, token: str) -> str:
    response = client.get("/auth/me", headers=auth_headers(token))
    assert response.status_code == 200, response.text
    return response.json()["university_id"]


def add_member(
    db: Session,
    *,
    university_id: str,
    slug: str,
    role: Role,
    local: str,
) -> User:
    """Add an editor or viewer to an existing university and return the new user."""
    user = User(email=email_for(slug, local), password_hash=hash_password(DEFAULT_PASSWORD))
    db.add(user)
    db.flush()
    db.add(Membership(university_id=university_id, user_id=user.id, role=role.value))
    db.commit()
    return user


def login(client: TestClient, email: str, password: str = DEFAULT_PASSWORD) -> str:
    response = client.post("/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def create_conference(
    db: Session,
    *,
    university_id: str,
    external_id: str,
    title: str = "Test Conference",
    year: int = 2026,
    source_system: str = TEST_SOURCE_SYSTEM,
) -> Conference:
    """Insert a source-linked conference directly, bypassing any HTTP endpoint.

    Phase 1 deliberately exposes no conference-creation endpoint: conferences arrive from
    a university's own data source once an authorized adapter exists.
    """
    conference = Conference(
        university_id=university_id,
        source_system=source_system,
        source_external_id=external_id,
        title=title,
        year=year,
        source_payload={"external_id": external_id},
    )
    db.add(conference)
    db.commit()
    return conference
