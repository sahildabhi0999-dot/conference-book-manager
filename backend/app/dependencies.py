from collections.abc import Callable
from typing import Annotated
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.database import get_db
from app.models import Membership, RevokedToken, Role, User
from app.security import decode_access_token
from app.session_cookies import token_from_cookie

bearer = HTTPBearer(auto_error=False)
DbSession = Annotated[Session, Depends(get_db)]


class CurrentMembership:
    def __init__(self, user: User, membership: Membership):
        self.user = user
        self.membership = membership


def request_token(request: Request, credentials: HTTPAuthorizationCredentials | None) -> str | None:
    """The bearer token if one was sent, otherwise the browser's session cookie (CSRF-checked)."""
    if credentials is not None:
        return credentials.credentials
    return token_from_cookie(request)


def current_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    db: DbSession,
) -> User:
    token = request_token(request, credentials)
    if token is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    try:
        payload = decode_access_token(token)
        user_id = payload.get("sub")
    except jwt.PyJWTError:
        user_id = None
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")
    user = db.scalar(select(User).where(User.id == user_id, User.is_active.is_(True)))
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Active user required")
    # Tokens issued before "sign out everywhere" or a password reset carry an older version number.
    # Tokens without the claim (issued before this check existed) count as version 0.
    if int(payload.get("ver", 0)) != user.token_version:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session is no longer valid")
    jti = payload.get("jti")
    if jti and db.scalar(select(RevokedToken.jti).where(RevokedToken.jti == jti)) is not None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session is no longer valid")
    return user


def current_membership(
    user: Annotated[User, Depends(current_user)], db: DbSession
) -> CurrentMembership:
    return CurrentMembership(user, resolve_current_membership(user, db))


def resolve_current_membership(user: User, db: Session) -> Membership:
    memberships = list(db.scalars(
        select(Membership)
        .where(Membership.user_id == user.id)
        .limit(2)
    ))
    if not memberships:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Active membership required")
    if len(memberships) > 1:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A single university membership is required",
        )
    membership = memberships[0]
    if not membership.university.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Active university membership required",
        )
    return membership


def require_roles(*roles: Role) -> Callable:
    allowed = {role.value for role in roles}
    def dependency(current: Annotated[CurrentMembership, Depends(current_membership)]) -> CurrentMembership:
        if current.membership.role not in allowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient role")
        return current
    return dependency



def require_platform_admin() -> Callable:
    def dependency(current: Annotated[User, Depends(current_user)]) -> User:
        if not current.is_platform_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Platform administrator required",
            )
        return current

    return dependency
