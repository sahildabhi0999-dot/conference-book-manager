"""Staff management: invitations, roles and access revocation (owners only), plus acceptance.

Rules
-----
* Only owners manage staff (approved permission matrix, see app/permissions.py).
* A university always keeps at least one owner: the last owner can be neither demoted nor removed.
* A person belongs to at most one university (the existing single-membership rule). Addresses
  already used by another account cannot be invited; the answer does not say which university.
* Invitation tokens are random (256 bits); only their SHA-256 digest is stored. The link is shown
  to the owner once (and e-mailed when SMTP is configured); it expires after INVITATION_DAYS.
* Removing someone deletes their membership and signs them out on every device (token_version).
  Their account and anything they created stay in place.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import func, select

from app.config import get_settings
from app.dependencies import DbSession
from app.mailer import send_email
from app.models import AuditEvent, Membership, Role, StaffInvitation, University, User
from app.permissions import OwnerMembership
from app.rate_limit import client_ip, limiters
from app.schemas import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, TokenResponse
from app.security import create_access_token, hash_password, verify_password
from app.session_cookies import token_response

router = APIRouter(prefix="/staff", tags=["staff"])
public_router = APIRouter(prefix="/invitations", tags=["staff"])
RoleName = Literal["owner", "editor", "viewer"]
INVALID_INVITATION = "This invitation link is invalid, expired or already used. Ask your university owner for a new one."


class InviteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr
    role: RoleName


class RoleChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: RoleName


class InvitationToken(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class AcceptInvitation(InvitationToken):
    password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _audit(db, university_id: str, actor: str | None, action: str, entity_id: str, details: dict) -> None:
    db.add(AuditEvent(university_id=university_id, actor_user_id=actor, action=action, entity_type="staff", entity_id=entity_id, details=details))


def _pending(invitation: StaffInvitation) -> bool:
    return invitation.accepted_at is None and invitation.revoked_at is None and _aware(invitation.expires_at) > _now()


def _invitation_dict(db, invitation: StaffInvitation) -> dict:
    inviter = db.scalar(select(User.email).where(User.id == invitation.invited_by_user_id)) if invitation.invited_by_user_id else None
    return {
        "id": invitation.id,
        "email": invitation.email,
        "role": invitation.role,
        "invited_by": inviter,
        "created_at": invitation.created_at.isoformat() if invitation.created_at else None,
        "expires_at": _aware(invitation.expires_at).isoformat(),
    }


def _owner_count(db, university_id: str) -> int:
    return db.scalar(select(func.count()).select_from(Membership).where(Membership.university_id == university_id, Membership.role == Role.OWNER.value)) or 0


def _member(db, university_id: str, user_id: str) -> Membership:
    membership = db.scalar(select(Membership).where(Membership.university_id == university_id, Membership.user_id == user_id))
    if membership is None:
        raise HTTPException(status_code=404, detail="Staff member not found")
    return membership


# ------------------------------------------------------------------------------ owner endpoints


@router.get("")
def list_staff(db: DbSession, current: OwnerMembership) -> dict:
    university_id = current.membership.university_id
    rows = db.execute(
        select(Membership, User).join(User, User.id == Membership.user_id).where(Membership.university_id == university_id).order_by(User.email)
    ).all()
    members = [
        {
            "user_id": user.id,
            "email": user.email,
            "role": membership.role,
            "active": user.is_active,
            "joined_at": membership.created_at.isoformat() if membership.created_at else None,
            "is_you": user.id == current.user.id,
        }
        for membership, user in rows
    ]
    invitations = [
        _invitation_dict(db, invitation)
        for invitation in db.scalars(
            select(StaffInvitation).where(StaffInvitation.university_id == university_id).order_by(StaffInvitation.created_at.desc())
        )
        if _pending(invitation)
    ]
    return {"members": members, "invitations": invitations}


@router.post("/invitations", status_code=status.HTTP_201_CREATED)
def invite(payload: InviteRequest, background_tasks: BackgroundTasks, db: DbSession, current: OwnerMembership) -> dict:
    settings = get_settings()
    university_id = current.membership.university_id
    email = payload.email.lower()
    existing_user = db.scalar(select(User).where(func.lower(User.email) == email))
    if existing_user is not None:
        if db.scalar(select(Membership.id).where(Membership.user_id == existing_user.id, Membership.university_id == university_id)):
            raise HTTPException(status_code=409, detail="This person is already a member of your university.")
        if existing_user.is_platform_admin or db.scalar(select(Membership.id).where(Membership.user_id == existing_user.id)):
            raise HTTPException(status_code=409, detail="This address cannot be invited because it is already used by another account.")
    for invitation in db.scalars(select(StaffInvitation).where(StaffInvitation.university_id == university_id, StaffInvitation.email == email)):
        if _pending(invitation):
            raise HTTPException(status_code=409, detail="This address already has a pending invitation. Revoke it to send a new one.")

    token = secrets.token_urlsafe(32)
    invitation = StaffInvitation(
        university_id=university_id,
        email=email,
        role=payload.role,
        token_hash=_digest(token),
        invited_by_user_id=current.user.id,
        expires_at=_now() + timedelta(days=settings.invitation_days),
    )
    db.add(invitation)
    db.flush()
    _audit(db, university_id, current.user.id, "staff.invite", invitation.id, {"email": email, "role": payload.role})
    db.commit()
    db.refresh(invitation)

    link = f"{settings.frontend_origin.rstrip('/')}/invitation?token={token}"
    university = db.get(University, university_id)
    email_queued = bool(settings.smtp_host)
    if email_queued:
        background_tasks.add_task(
            send_email,
            email,
            f"You are invited to {university.name} on ConferenceBookManager",
            f"{current.user.email} invited you to join {university.name} as {payload.role}.\n\n"
            f"Open this link within {settings.invitation_days} days to accept:\n{link}\n\n"
            "If you did not expect this invitation, you can ignore this email.",
        )
    # The link is returned exactly once so the owner can share it when email is not configured.
    return {"invitation": _invitation_dict(db, invitation), "invite_url": link, "email_queued": email_queued}


@router.delete("/invitations/{invitation_id}", status_code=status.HTTP_204_NO_CONTENT, response_model=None)
def revoke_invitation(invitation_id: str, db: DbSession, current: OwnerMembership) -> None:
    university_id = current.membership.university_id
    invitation = db.scalar(select(StaffInvitation).where(StaffInvitation.id == invitation_id, StaffInvitation.university_id == university_id))
    if invitation is None or not _pending(invitation):
        raise HTTPException(status_code=404, detail="Pending invitation not found")
    invitation.revoked_at = _now()
    _audit(db, university_id, current.user.id, "staff.invite_revoke", invitation.id, {"email": invitation.email})
    db.commit()


@router.patch("/members/{user_id}")
def change_role(user_id: str, payload: RoleChange, db: DbSession, current: OwnerMembership) -> dict:
    university_id = current.membership.university_id
    membership = _member(db, university_id, user_id)
    if membership.role == payload.role:
        return {"user_id": user_id, "role": membership.role}
    if membership.role == Role.OWNER.value and _owner_count(db, university_id) <= 1:
        raise HTTPException(status_code=409, detail="A university needs at least one owner. Make someone else an owner first.")
    previous = membership.role
    membership.role = payload.role
    _audit(db, university_id, current.user.id, "staff.role_change", user_id, {"from": previous, "to": payload.role})
    db.commit()
    return {"user_id": user_id, "role": membership.role}


@router.delete("/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT, response_model=None)
def remove_member(user_id: str, db: DbSession, current: OwnerMembership) -> None:
    university_id = current.membership.university_id
    membership = _member(db, university_id, user_id)
    if membership.role == Role.OWNER.value and _owner_count(db, university_id) <= 1:
        raise HTTPException(status_code=409, detail="A university needs at least one owner. Make someone else an owner first.")
    user = db.get(User, user_id)
    db.delete(membership)
    if user is not None:
        user.token_version += 1  # ends every session of the removed person immediately
    _audit(db, university_id, current.user.id, "staff.remove", user_id, {"email": user.email if user else None, "role": membership.role})
    db.commit()


# ------------------------------------------------------------------------------ acceptance (public)


def _usable_invitation(db, token: str, request: Request) -> StaffInvitation:
    ip = client_ip(request)
    limits = limiters()
    wait = limits.reset_guess.retry_after(f"invite|{ip}")
    if wait:
        raise HTTPException(status_code=429, detail="Too many attempts. Try again later.", headers={"Retry-After": str(wait)})
    invitation = db.scalar(select(StaffInvitation).where(StaffInvitation.token_hash == _digest(token)))
    if invitation is None or not _pending(invitation):
        limits.reset_guess.record_failure(f"invite|{ip}")
        raise HTTPException(status_code=400, detail=INVALID_INVITATION)
    return invitation


@public_router.post("/inspect")
def inspect_invitation(payload: InvitationToken, request: Request, db: DbSession) -> dict:
    invitation = _usable_invitation(db, payload.token, request)
    university = db.get(University, invitation.university_id)
    account_exists = db.scalar(select(User.id).where(func.lower(User.email) == invitation.email)) is not None
    return {
        "university": university.name if university else "",
        "email": invitation.email,
        "role": invitation.role,
        "account_exists": account_exists,
        "expires_at": _aware(invitation.expires_at).isoformat(),
    }


@public_router.post("/accept", response_model=TokenResponse)
def accept_invitation(payload: AcceptInvitation, request: Request, response: Response, db: DbSession) -> TokenResponse:
    invitation = _usable_invitation(db, payload.token, request)
    university = db.get(University, invitation.university_id)
    if university is None or not university.is_active:
        raise HTTPException(status_code=400, detail=INVALID_INVITATION)
    user = db.scalar(select(User).where(func.lower(User.email) == invitation.email))
    if user is None:
        if len(payload.password) < MIN_PASSWORD_LENGTH:
            raise HTTPException(
                status_code=422,
                detail=[{"loc": ["body", "password"], "msg": f"Use at least {MIN_PASSWORD_LENGTH} characters.", "type": "too_short"}],
            )
        user = User(email=invitation.email, password_hash=hash_password(payload.password))
        db.add(user)
        db.flush()
    else:
        # An existing account must prove it is theirs; it must not belong to a university already.
        if not user.is_active or not verify_password(payload.password, user.password_hash):
            limiters().reset_guess.record_failure(f"invite|{client_ip(request)}")
            raise HTTPException(status_code=401, detail="The password does not match the existing account for this address.")
        if user.is_platform_admin or db.scalar(select(Membership.id).where(Membership.user_id == user.id)):
            raise HTTPException(status_code=409, detail="This account already belongs to a university and cannot join another one.")
    db.add(Membership(university_id=invitation.university_id, user_id=user.id, role=invitation.role))
    invitation.accepted_at = _now()
    invitation.accepted_user_id = user.id
    _audit(db, invitation.university_id, user.id, "staff.accept", invitation.id, {"email": invitation.email, "role": invitation.role})
    db.commit()
    return token_response(request, response, create_access_token(user.id, user.token_version))
