"""Browser sessions in httpOnly cookies, with double-submit CSRF protection.

* A sign-in request that sends ``X-CBM-Session: university`` (or ``admin``) receives its session as
  an httpOnly, SameSite=Strict cookie (Secure in production) instead of a token in the response
  body, so page scripts can never read it. The two scopes use separate cookies, so a platform
  admin and a university user can still be signed in side by side, as before.
* Requests authenticated by such a cookie name their scope in the same header. Any request that
  can change data (not GET/HEAD/OPTIONS) must also send ``X-CSRF-Token`` equal to the readable
  ``cbm_csrf`` cookie; another site can neither read that cookie nor set the header.
* ``Authorization: Bearer`` keeps working unchanged for API clients and scripts.
"""

from __future__ import annotations

import secrets
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, Response, status

from app.config import get_settings
from app.cors import is_local_host
from app.schemas import TokenResponse

SCOPE_HEADER = "X-CBM-Session"
CSRF_HEADER = "X-CSRF-Token"
CSRF_COOKIE = "cbm_csrf"
SCOPES = ("university", "admin")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def cookie_name(scope: str) -> str:
    return f"cbm_session_{scope}"


def requested_scope(request: Request) -> str | None:
    value = (request.headers.get(SCOPE_HEADER) or "").strip().lower()
    if not value:
        return None
    if value not in SCOPES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{SCOPE_HEADER} must be one of: {', '.join(SCOPES)}")
    return value


def _secure() -> bool:
    settings = get_settings()
    if settings.session_cookie_secure is not None:
        return settings.session_cookie_secure
    if settings.app_environment.lower() != "production":
        return False
    # A local install served over plain http (http://localhost:3001, or a phone on the same Wi-Fi opening
    # http://192.168.x.x:3001) cannot keep Secure cookies, so signing in would silently fail there.
    origin = urlsplit(settings.frontend_origin.strip())
    return not (origin.scheme == "http" and is_local_host(origin.hostname))


def issue(response: Response, request: Request, token: str, scope: str) -> None:
    max_age = get_settings().access_token_expire_minutes * 60
    secure = _secure()
    response.set_cookie(cookie_name(scope), token, max_age=max_age, httponly=True, secure=secure, samesite="strict", path="/")
    # Keep one CSRF value per browser so the other scope's tab keeps working.
    csrf = request.cookies.get(CSRF_COOKIE) or secrets.token_urlsafe(32)
    response.set_cookie(CSRF_COOKIE, csrf, max_age=max_age, httponly=False, secure=secure, samesite="strict", path="/")


def clear(response: Response, scope: str) -> None:
    response.delete_cookie(cookie_name(scope), path="/", secure=_secure(), httponly=True, samesite="strict")


def token_response(request: Request, response: Response, token: str) -> TokenResponse:
    """Answer a successful sign-in: as a cookie when the browser asked for one, else as a bearer token."""
    scope = requested_scope(request)
    if scope is None:
        return TokenResponse(access_token=token)
    issue(response, request, token, scope)
    return TokenResponse(access_token="", token_type="cookie")


def token_from_cookie(request: Request) -> str | None:
    """Return the session token from a cookie, enforcing CSRF for state-changing requests."""
    scope = requested_scope(request)
    if scope is None:
        present = [s for s in SCOPES if request.cookies.get(cookie_name(s))]
        if len(present) != 1:
            return None  # no cookie, or ambiguous: the client must say which session it means
        scope = present[0]
    token = request.cookies.get(cookie_name(scope))
    if not token:
        return None
    if request.method.upper() not in SAFE_METHODS:
        sent = request.headers.get(CSRF_HEADER) or ""
        expected = request.cookies.get(CSRF_COOKIE) or ""
        if not expected or not secrets.compare_digest(sent, expected):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Missing or invalid CSRF token. Reload the page and try again.")
    return token
