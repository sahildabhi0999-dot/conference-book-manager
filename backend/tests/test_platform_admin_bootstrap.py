import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.bootstrap_platform_admin import create_first_platform_admin, main
from app.dependencies import require_platform_admin
from app.models import Membership, Role, University, User
from app.security import verify_password

PASSWORD = "CorrectHorseBatteryStaple!"


def test_bootstrap_creates_a_separate_platform_admin_without_membership(db: Session) -> None:
    admin = create_first_platform_admin(db, "Platform.Admin@example.com", PASSWORD)

    assert admin.email == "platform.admin@example.com"
    assert admin.is_platform_admin is True
    assert verify_password(PASSWORD, admin.password_hash)
    assert db.scalar(select(Membership.id).where(Membership.user_id == admin.id)) is None


def test_bootstrap_does_not_promote_an_existing_account(db: Session) -> None:
    existing = User(email="existing@example.com", password_hash="not-used")
    db.add(existing)
    db.commit()

    with pytest.raises(ValueError, match="does not promote"):
        create_first_platform_admin(db, existing.email, PASSWORD)

    db.refresh(existing)
    assert existing.is_platform_admin is False


def test_bootstrap_refuses_to_create_a_second_platform_admin(db: Session) -> None:
    create_first_platform_admin(db, "first@example.com", PASSWORD)

    with pytest.raises(ValueError, match="already exists"):
        create_first_platform_admin(db, "second@example.com", PASSWORD)

    assert db.scalar(select(User.id).where(User.email == "second@example.com")) is None


def test_platform_admin_authorization_is_separate_from_membership_roles(db: Session) -> None:
    guard = require_platform_admin()
    admin = User(email="admin@example.com", password_hash="unused", is_platform_admin=True)
    owner = User(email="owner@example.com", password_hash="unused")
    university = University(name="Sample University", slug="sample")
    db.add_all([admin, owner, university])
    db.flush()
    db.add(Membership(university_id=university.id, user_id=owner.id, role=Role.OWNER.value))
    db.commit()

    assert guard(admin) is admin
    with pytest.raises(HTTPException) as error:
        guard(owner)
    assert error.value.status_code == 403


def test_command_requires_explicit_bootstrap_enablement(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    monkeypatch.setattr(
        "app.bootstrap_platform_admin.get_settings",
        lambda: SimpleNamespace(platform_admin_bootstrap_enabled=False),
    )

    with pytest.raises(SystemExit, match="Bootstrap is disabled"):
        main()
