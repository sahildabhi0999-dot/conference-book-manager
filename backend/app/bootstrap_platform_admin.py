"""One-time interactive bootstrap for the first platform administrator."""

from getpass import getpass

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal
from app.models import User
from app.schemas import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH
from app.security import hash_password


def create_first_platform_admin(db: Session, email: str, password: str) -> User:
    """Create a new global admin; never promotes an existing university user."""
    email = str(TypeAdapter(EmailStr).validate_python(email)).lower()
    if len(password) < MIN_PASSWORD_LENGTH or len(password) > MAX_PASSWORD_LENGTH:
        raise ValueError(
            f"Password must be between {MIN_PASSWORD_LENGTH} and {MAX_PASSWORD_LENGTH} characters."
        )
    if db.scalar(select(User.id).where(User.is_platform_admin.is_(True))) is not None:
        raise ValueError("A platform administrator already exists.")
    if db.scalar(select(User.id).where(User.email == email)) is not None:
        raise ValueError("That email already belongs to an account; bootstrap does not promote accounts.")

    user = User(
        email=email,
        password_hash=hash_password(password),
        is_platform_admin=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def main() -> None:
    if not get_settings().platform_admin_bootstrap_enabled:
        raise SystemExit("Bootstrap is disabled; explicitly enable PLATFORM_ADMIN_BOOTSTRAP_ENABLED.")

    try:
        email = str(TypeAdapter(EmailStr).validate_python(input("Platform admin email: ").strip())).lower()
    except ValidationError as exc:
        raise SystemExit("A valid email address is required.") from exc

    password = getpass("Platform admin password: ")
    confirmation = getpass("Confirm platform admin password: ")
    if password != confirmation:
        raise SystemExit("Passwords did not match.")
    if len(password) < MIN_PASSWORD_LENGTH or len(password) > MAX_PASSWORD_LENGTH:
        raise SystemExit(
            f"Password must be between {MIN_PASSWORD_LENGTH} and {MAX_PASSWORD_LENGTH} characters."
        )
    if input("Create the first platform administrator? [y/N] ").strip().lower() != "y":
        raise SystemExit("Bootstrap cancelled.")

    with SessionLocal() as db:
        create_first_platform_admin(db, email, password)
    print("First platform administrator created.")


if __name__ == "__main__":
    main()
