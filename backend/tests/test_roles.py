"""Server-side role authorization for owner / editor / viewer.

Role checks must be enforced by the API from the stored membership row. Nothing a client
sends - headers, query parameters or request bodies - may elevate its own role.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Role
from factories import (
    add_member,
    auth_headers,
    email_for,
    login,
    register_university,
    university_id_for,
)

OWNER_ONLY_PATH = "/audit-events"
READ_PATHS = ["/conferences", "/auth/me"]


@pytest.fixture()
def role_tokens(client: TestClient, db: Session) -> dict[str, str]:
    """One token per role, all belonging to the same university."""
    owner_token = register_university(client, "alpha")
    university_id = university_id_for(client, owner_token)

    tokens = {"owner": owner_token}
    for role in (Role.EDITOR, Role.VIEWER):
        add_member(
            db,
            university_id=university_id,
            slug="alpha",
            role=role,
            local=role.value,
        )
        tokens[role.value] = login(client, email_for("alpha", role.value))
    return tokens


@pytest.mark.parametrize("role", ["editor", "viewer"])
def test_non_owners_are_forbidden_from_the_audit_log(
    client: TestClient, role_tokens: dict[str, str], role: str
) -> None:
    response = client.get(OWNER_ONLY_PATH, headers=auth_headers(role_tokens[role]))

    assert response.status_code == 403


def test_the_owner_can_read_the_audit_log(
    client: TestClient, role_tokens: dict[str, str]
) -> None:
    response = client.get(OWNER_ONLY_PATH, headers=auth_headers(role_tokens["owner"]))

    assert response.status_code == 200
    assert isinstance(response.json(), list)


@pytest.mark.parametrize("role", ["owner", "editor", "viewer"])
@pytest.mark.parametrize("path", READ_PATHS)
def test_every_role_can_perform_read_requests(
    client: TestClient, role_tokens: dict[str, str], role: str, path: str
) -> None:
    assert client.get(path, headers=auth_headers(role_tokens[role])).status_code == 200


@pytest.mark.parametrize("path", [*READ_PATHS, OWNER_ONLY_PATH])
def test_anonymous_callers_are_rejected(client: TestClient, path: str) -> None:
    assert client.get(path).status_code == 401


def test_a_client_cannot_grant_itself_the_owner_role(
    client: TestClient, role_tokens: dict[str, str]
) -> None:
    """A viewer claiming to be an owner in its own request must still be refused."""
    spoofed = {
        **auth_headers(role_tokens["viewer"]),
        "X-Role": Role.OWNER.value,
        "Role": Role.OWNER.value,
    }

    assert client.get(OWNER_ONLY_PATH, headers=spoofed).status_code == 403
    assert (
        client.get(OWNER_ONLY_PATH, headers=spoofed, params={"role": Role.OWNER.value}).status_code
        == 403
    )


def test_role_comes_from_the_membership_row_not_the_token(
    client: TestClient, db: Session, role_tokens: dict[str, str]
) -> None:
    """Promoting the stored membership immediately grants access; the token is unchanged."""
    viewer_token = role_tokens["viewer"]
    assert client.get(OWNER_ONLY_PATH, headers=auth_headers(viewer_token)).status_code == 403

    from sqlalchemy import select

    from app.models import Membership, User

    viewer = db.scalar(select(User).where(User.email == email_for("alpha", "viewer")))
    assert viewer is not None
    membership = db.scalar(select(Membership).where(Membership.user_id == viewer.id))
    assert membership is not None
    membership.role = Role.OWNER.value
    db.commit()

    assert client.get(OWNER_ONLY_PATH, headers=auth_headers(viewer_token)).status_code == 200
