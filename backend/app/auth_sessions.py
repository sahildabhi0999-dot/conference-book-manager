"""Sign-out endpoints that actually end a session on the server.

* ``POST /auth/logout`` revokes the token that made the request (this device only).
* ``POST /auth/logout-all`` raises the user's ``token_version``, which invalidates every token
  issued to that user before now (all devices).
* ``POST /auth/change-password`` (Settings) checks the current password, sets the new one and signs
  the account out on every other device; this device gets a fresh session.

Revoked token ids are kept only until the token would have expired anyway, then purged.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import delete, select

from app import session_cookies
from app.dependencies import DbSession, bearer, current_user, request_token
from app.models import AuditEvent, Membership, RevokedToken, User
from app.rate_limit import client_ip, limiters
from app.schemas import ChangePasswordRequest, TokenResponse
from app.security import create_access_token, decode_access_token, hash_password, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def logout(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    user: Annotated[User, Depends(current_user)],
    db: DbSession,
) -> Response:
    # current_user already verified the token, so decoding cannot fail here.
    token = request_token(request, credentials)
    claims = decode_access_token(token) if token else {}
    jti = claims.get("jti")
    now = datetime.now(UTC)
    db.execute(delete(RevokedToken).where(RevokedToken.expires_at < now))
    if jti and db.get(RevokedToken, jti) is None:
        expires_at = datetime.fromtimestamp(int(claims["exp"]), UTC) if claims.get("exp") else now
        db.add(RevokedToken(jti=jti, user_id=user.id, expires_at=expires_at))
    db.commit()
    return _signed_out(request)


def _signed_out(request: Request) -> Response:
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    scope = session_cookies.requested_scope(request)
    if scope is not None:
        session_cookies.clear(response, scope)
    return response


@router.post(
    "/logout-all",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def logout_everywhere(request: Request, user: Annotated[User, Depends(current_user)], db: DbSession) -> Response:
    user.token_version += 1
    db.commit()
    return _signed_out(request)


@router.post("/change-password", response_model=TokenResponse)
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    response: Response,
    user: Annotated[User, Depends(current_user)],
    db: DbSession,
) -> TokenResponse:
    # The current password is a password guess like any sign-in, so the same limits apply.
    limits = limiters()
    key = f"{user.email}|{client_ip(request)}"
    wait = limits.login_account.retry_after(key)
    if wait:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many wrong passwords. Try again later.",
            headers={"Retry-After": str(wait)},
        )
    if not verify_password(payload.current_password, user.password_hash):
        limits.login_account.record_failure(key)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"message": "Your current password is wrong.", "field": "current_password"},
        )
    if verify_password(payload.new_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"message": "Choose a new password that is different from your current one.", "field": "new_password"},
        )
    limits.login_account.reset(key)
    user.password_hash = hash_password(payload.new_password)
    user.token_version += 1  # every other device signs in again
    membership = db.scalar(select(Membership).where(Membership.user_id == user.id))
    if membership is not None:
        db.add(
            AuditEvent(
                university_id=membership.university_id,
                actor_user_id=user.id,
                action="auth.password_changed",
                entity_type="user",
                entity_id=user.id,
                details={},
            )
        )
    db.commit()
    # This device keeps working with a new session that carries the new token_version.
    return session_cookies.token_response(request, response, create_access_token(user.id, user.token_version))
