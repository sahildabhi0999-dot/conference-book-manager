"""Public university registration requests and the Platform Admin decision workflow.

Anyone may submit a request; nothing is created (no university, no user) until a Platform
Admin approves it. The public endpoint answers identically whether or not the email is
already known, so it cannot be used to discover registered accounts.
"""

import re
import time
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.dependencies import DbSession, require_platform_admin
from app.rate_limit import client_ip
from app.models import (
    AuditEvent,
    Membership,
    RegistrationStatus,
    Role,
    University,
    UniversityRegistrationRequest,
    User,
)
from app.schemas import (
    UniversityRegistrationApprove,
    UniversityRegistrationCreate,
    UniversityRegistrationReceived,
    UniversityRegistrationReject,
    UniversityRegistrationResponse,
)
from app.security import hash_password

public_router = APIRouter(prefix="/university-registrations", tags=["registration"])
router = APIRouter(prefix="/platform-admin/university-registrations", tags=["platform-admin"])
PlatformAdmin = Annotated[User, Depends(require_platform_admin())]

RECEIVED_MESSAGE = (
    "Your registration request has been received. A platform administrator will review it "
    "and contact you at the email address provided."
)

# Per-process sliding window. It limits casual abuse of the public endpoint; a shared limiter
# (reverse proxy or Redis) is still needed for multi-process production deployments.
RATE_LIMIT_MAX_REQUESTS = 5
RATE_LIMIT_WINDOW_SECONDS = 3600
MAX_TRACKED_CLIENTS = 10_000
_attempts: dict[str, list[float]] = {}


def reset_rate_limiter() -> None:
    _attempts.clear()


def _enforce_rate_limit(client_key: str) -> None:
    now = time.monotonic()
    window_start = now - RATE_LIMIT_WINDOW_SECONDS
    recent = [stamp for stamp in _attempts.get(client_key, []) if stamp > window_start]
    if len(recent) >= RATE_LIMIT_MAX_REQUESTS:
        _attempts[client_key] = recent
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many registration requests. Try again later.",
        )
    if client_key not in _attempts and len(_attempts) >= MAX_TRACKED_CLIENTS:
        _attempts.clear()
    recent.append(now)
    _attempts[client_key] = recent


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:100].strip("-")
    return slug if len(slug) >= 2 else "university"


@public_router.post(
    "",
    response_model=UniversityRegistrationReceived,
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_registration(
    payload: UniversityRegistrationCreate,
    request: Request,
    db: DbSession,
) -> UniversityRegistrationReceived:
    # Same proxy-aware address as sign-in: behind a reverse proxy every visitor would otherwise
    # share the proxy's address and one bucket of 5 requests per hour.
    _enforce_rate_limit(client_ip(request))

    email = payload.contact_email.lower()
    known_user = db.scalar(select(User.id).where(func.lower(User.email) == email))
    pending = db.scalar(
        select(UniversityRegistrationRequest.id).where(
            func.lower(UniversityRegistrationRequest.contact_email) == email,
            UniversityRegistrationRequest.status == RegistrationStatus.PENDING.value,
        )
    )
    if known_user is None and pending is None:
        db.add(
            UniversityRegistrationRequest(
                university_name=payload.university_name,
                requested_slug=slugify(payload.university_name),
                contact_name=payload.contact_name,
                contact_email=email,
                password_hash=hash_password(payload.password),
            )
        )
        db.commit()
    return UniversityRegistrationReceived(message=RECEIVED_MESSAGE)


def _get_request(db: DbSession, request_id: str) -> UniversityRegistrationRequest:
    item = db.get(UniversityRegistrationRequest, request_id)
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registration request not found")
    return item


def _require_pending(item: UniversityRegistrationRequest) -> None:
    if item.status != RegistrationStatus.PENDING.value:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Registration request was already {item.status}",
        )


@router.get("", response_model=list[UniversityRegistrationResponse])
def list_registrations(
    db: DbSession,
    _: PlatformAdmin,
    status_filter: Annotated[
        str | None, Query(alias="status", pattern="^(pending|approved|rejected|awaiting_payment|superseded)$")
    ] = None,
) -> list[UniversityRegistrationRequest]:
    query = select(UniversityRegistrationRequest).order_by(
        UniversityRegistrationRequest.created_at.desc(), UniversityRegistrationRequest.id
    )
    if status_filter is not None:
        query = query.where(UniversityRegistrationRequest.status == status_filter)
    return list(db.scalars(query))


@router.post("/{request_id}/approve", response_model=UniversityRegistrationResponse)
def approve_registration(
    request_id: str,
    db: DbSession,
    actor: PlatformAdmin,
    payload: UniversityRegistrationApprove | None = None,
) -> UniversityRegistrationRequest:
    item = _get_request(db, request_id)
    _require_pending(item)

    slug = (payload.slug if payload is not None and payload.slug else item.requested_slug)
    if db.scalar(select(University.id).where(University.slug == slug)) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="University slug already exists; approve again with a different slug",
        )
    if db.scalar(select(User.id).where(func.lower(User.email) == item.contact_email.lower())) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User email already exists")

    try:
        university = University(name=item.university_name, slug=slug, is_active=True)
        db.add(university)
        db.flush()
        owner = User(email=item.contact_email.lower(), password_hash=item.password_hash)
        db.add(owner)
        db.flush()
        db.add(Membership(university_id=university.id, user_id=owner.id, role=Role.OWNER.value))
        item.status = RegistrationStatus.APPROVED.value
        item.reviewed_by_user_id = actor.id
        item.reviewed_at = datetime.now(timezone.utc)
        item.university_id = university.id
        item.decision_reason = None
        db.add(
            AuditEvent(
                university_id=university.id,
                actor_user_id=actor.id,
                action="platform_admin.registration.approve",
                entity_type="university_registration_request",
                entity_id=item.id,
                details={"slug": slug},
            )
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="University or owner account conflicts with an existing record",
        ) from exc
    db.refresh(item)
    return item


@router.post("/{request_id}/reject", response_model=UniversityRegistrationResponse)
def reject_registration(
    request_id: str,
    payload: UniversityRegistrationReject,
    db: DbSession,
    actor: PlatformAdmin,
) -> UniversityRegistrationRequest:
    item = _get_request(db, request_id)
    _require_pending(item)
    item.status = RegistrationStatus.REJECTED.value
    item.decision_reason = payload.reason
    item.reviewed_by_user_id = actor.id
    item.reviewed_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(item)
    return item
