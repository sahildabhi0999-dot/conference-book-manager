"""Forgot-password and reset-password endpoints.

Design
------
* ``POST /auth/forgot-password`` always answers 202 with the same message, whether or not the
  address belongs to an account, so it cannot be used to discover which emails are registered.
* The emailed token is random (256 bits). Only its SHA-256 digest is stored, so a database leak
  does not expose usable links. A token works once and expires after
  ``PASSWORD_RESET_TOKEN_MINUTES``; requesting a new link voids the earlier ones.
* ``POST /auth/reset-password`` returns one generic 400 for unknown, used or expired tokens and
  counts bad attempts per client IP.
* A successful reset raises the user's ``token_version``, so every session opened with the old
  password (on any device) stops working immediately.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, status
from sqlalchemy import select, update

from app.config import get_settings
from app.dependencies import DbSession
from app.mailer import send_email
from app.models import AuditEvent, Membership, PasswordResetToken, User
from app.rate_limit import client_ip, limiters
from app.schemas import ForgotPasswordRequest, MessageResponse, ResetPasswordRequest
from app.security import hash_password

router = APIRouter(prefix="/auth", tags=["auth"])

FORGOT_MESSAGE = "If an account exists for that address, a password reset link has been sent."
INVALID_TOKEN_MESSAGE = "This reset link is invalid or has expired. Request a new one."


def hash_reset_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _too_many(retry_after: int) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail="Too many attempts. Try again later.",
        headers={"Retry-After": str(retry_after)},
    )


def _reset_link(token: str) -> str:
    return f"{get_settings().frontend_origin.rstrip('/')}/reset-password?token={token}"


@router.post("/forgot-password", response_model=MessageResponse, status_code=status.HTTP_202_ACCEPTED)
def forgot_password(
    payload: ForgotPasswordRequest, request: Request, background_tasks: BackgroundTasks, db: DbSession
) -> MessageResponse:
    settings = get_settings()
    ip = client_ip(request)
    email = payload.email.lower()
    limits = limiters()
    wait = max(limits.reset_request.retry_after(email), limits.reset_ip.retry_after(ip))
    if wait:
        raise _too_many(wait)
    # Every request counts, so the same address cannot be flooded with emails.
    limits.reset_request.record_failure(email)
    limits.reset_ip.record_failure(ip)

    user = db.scalar(select(User).where(User.email == email))
    if user is not None and user.is_active:
        now = datetime.now(UTC)
        db.execute(
            update(PasswordResetToken)
            .where(PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None))
            .values(used_at=now)
        )
        token = secrets.token_urlsafe(32)
        db.add(
            PasswordResetToken(
                user_id=user.id,
                token_hash=hash_reset_token(token),
                expires_at=now + timedelta(minutes=settings.password_reset_token_minutes),
                requested_ip=ip,
            )
        )
        db.commit()
        background_tasks.add_task(
            send_email,
            user.email,
            "Reset your ConferenceBookManager password",
            "Someone asked to reset the password for this account.\n\n"
            f"Open this link within {settings.password_reset_token_minutes} minutes to choose a new password:\n"
            f"{_reset_link(token)}\n\n"
            "If you did not ask for this, ignore this email. Your password has not changed.",
        )
    return MessageResponse(message=FORGOT_MESSAGE)


@router.post("/reset-password", response_model=MessageResponse)
def reset_password(payload: ResetPasswordRequest, request: Request, db: DbSession) -> MessageResponse:
    ip = client_ip(request)
    limits = limiters()
    wait = limits.reset_guess.retry_after(ip)
    if wait:
        raise _too_many(wait)

    now = datetime.now(UTC)
    record = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_reset_token(payload.token)))
    user = db.get(User, record.user_id) if record is not None else None
    usable = (
        record is not None
        and record.used_at is None
        and _aware(record.expires_at) > now
        and user is not None
        and user.is_active
    )
    if not usable or record is None or user is None:
        limits.reset_guess.record_failure(ip)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_TOKEN_MESSAGE)

    user.password_hash = hash_password(payload.password)
    user.token_version += 1  # signs the account out everywhere
    db.execute(
        update(PasswordResetToken)
        .where(PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None))
        .values(used_at=now)
    )
    membership = db.scalar(select(Membership).where(Membership.user_id == user.id))
    if membership is not None:
        db.add(
            AuditEvent(
                university_id=membership.university_id,
                actor_user_id=user.id,
                action="auth.password_reset",
                entity_type="user",
                entity_id=user.id,
                details={},
            )
        )
    db.commit()
    # A successful sign-in lock for this account is no longer meaningful: the owner proved control.
    limits.login_account.reset(f"{user.email}|{ip}")
    return MessageResponse(message="Your password has been changed. You can now sign in.")
