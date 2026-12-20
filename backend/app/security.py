"""Password hashing and JWT access tokens.

Password hashing
----------------
The `bcrypt <https://pypi.org/project/bcrypt/>`_ library is used directly instead of
Passlib. Passlib's last release was 1.7.4 (2020); against bcrypt >= 4.1 it fails while
probing for a historical truncation bug and raises
``ValueError: password cannot be longer than 72 bytes`` on the very first
``hash()`` call, which would make every registration and login fail.

bcrypt only reads the first 72 bytes of its input and ignores the rest, so two different
long passwords would otherwise produce the same hash. To prevent that, the UTF-8
password is first digested with SHA-256 and the digest is base64-encoded before it
reaches bcrypt (the same construction as Passlib's ``bcrypt_sha256``). A SHA-256 digest
is always 32 bytes, so its base64 form is always 44 bytes: the bcrypt input limit can
never be reached and the entire password always contributes to the hash.

Result format is the standard bcrypt string (``$2b$<cost>$<salt><checksum>``, 60 chars),
so hashes remain readable by any bcrypt implementation.

Token note
----------
Phase 1 issues short-lived signed JWTs and has no revocation list. Stateless tokens
cannot be withdrawn before they expire; production requires a token version column or a
revocation store, plus refresh-token rotation.
"""

from __future__ import annotations

import base64
import hashlib
from functools import lru_cache
from uuid import uuid4
from datetime import UTC, datetime, timedelta

import bcrypt
import jwt

from app.config import get_settings

BCRYPT_ROUNDS = 12
_TOKEN_SUBJECT_CLAIM = "sub"


def _prehash(password: str) -> bytes:
    """Return a fixed-length, bcrypt-safe representation of *password*."""
    digest = hashlib.sha256(password.encode("utf-8")).digest()
    return base64.b64encode(digest)


def hash_password(password: str) -> str:
    """Hash a plaintext password for storage. The plaintext is never persisted."""
    hashed = bcrypt.hashpw(_prehash(password), bcrypt.gensalt(rounds=BCRYPT_ROUNDS))
    return hashed.decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    """Return whether *password* matches *password_hash*.

    A malformed or truncated stored hash is treated as a failed match rather than
    propagating a ``ValueError`` out of the login endpoint.
    """
    try:
        return bcrypt.checkpw(_prehash(password), password_hash.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        return False


@lru_cache
def dummy_password_hash() -> str:
    """A throwaway hash, verified when an email is unknown so response time does not reveal it."""
    return hash_password("not-a-real-password-used-only-for-timing")


def create_access_token(user_id: str, token_version: int = 0) -> str:
    """Issue a short-lived signed bearer token identifying *user_id*.

    ``jti`` names this one token so it can be revoked on sign-out. ``ver`` is the user's
    ``token_version`` at issue time; raising the version on the user (password reset, "sign out
    everywhere") makes every older token stop working.
    """
    settings = get_settings()
    now = datetime.now(UTC)
    claims = {
        _TOKEN_SUBJECT_CLAIM: user_id,
        "exp": now + timedelta(minutes=settings.access_token_expire_minutes),
        "iat": now,
        "jti": uuid4().hex,
        "ver": token_version,
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict:
    """Verify a bearer token and return its claims. Raises ``jwt.PyJWTError`` when it is not valid."""
    settings = get_settings()
    return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
