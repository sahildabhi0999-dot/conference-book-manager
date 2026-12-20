from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select

from app.config import MOCK_PAYMENT_ENVIRONMENTS, get_settings
from app.cors import allowed_origin_regex, allowed_origins
from app.dependencies import (
    DbSession,
    CurrentMembership,
    current_membership,
    current_user,
    resolve_current_membership,
    require_roles,
)
from app.models import AuditEvent, Conference, Membership, Role, University, User
from app.schemas import (
    AuditEventResponse,
    ConferenceResponse,
    LoginRequest,
    MeResponse,
    RegisterRequest,
    TokenResponse,
    UniversityConferenceDetailResponse,
)
from app.auth_sessions import router as auth_sessions_router
from app.book_generation import router as book_generation_router
from app.password_reset import router as password_reset_router
from app.rate_limit import client_ip, limiters
from app.security import create_access_token, dummy_password_hash, hash_password, verify_password
from app.session_cookies import CSRF_HEADER, SCOPE_HEADER, token_response
from app.formatting_templates import router as formatting_templates_router
from app.platform_admin import router as platform_admin_router
from app.papers import router as papers_router
from app.front_matter import router as front_matter_router
from app.book_preview import router as book_preview_router
from app.poster_imports import router as poster_imports_router
from app.history import router as history_router
from app.generation_jobs import router as generation_jobs_router
from app.conference_sync import router as conference_sync_router
from app.staff import public_router as invitations_router
from app.staff import router as staff_router
from app.observability import configure_logging, request_context
from app.subscriptions import admin_router as subscriptions_admin_router
from app.subscriptions import router as subscriptions_router
from app.observability import router as observability_router
from app.generation_jobs import start_worker, stop_worker
from app.database import SessionLocal
from app.university_registration import public_router as registration_public_router
from app.university_registration import router as registration_admin_router

settings = get_settings()
configure_logging()
# The interactive docs publish the whole API surface; keep them for development only.
_docs_enabled = settings.app_environment.lower() != "production"
@asynccontextmanager
async def lifespan(_: FastAPI):
    start_worker(SessionLocal)
    try:
        yield
    finally:
        stop_worker()


app = FastAPI(
    lifespan=lifespan,
    title="ConferenceBookManager API",
    version="0.1.0",
    docs_url="/docs" if _docs_enabled else None,
    redoc_url="/redoc" if _docs_enabled else None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins(settings),
    allow_origin_regex=allowed_origin_regex(settings),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type", SCOPE_HEADER, CSRF_HEADER],
    expose_headers=["Accept-Ranges", "Content-Range", "Content-Length", "ETag"],
)
app.include_router(platform_admin_router)
app.include_router(registration_admin_router)
app.include_router(registration_public_router)
app.include_router(papers_router)
app.include_router(front_matter_router)
app.include_router(formatting_templates_router)
app.include_router(book_preview_router)
app.include_router(poster_imports_router)
app.include_router(history_router)
app.include_router(password_reset_router)
app.include_router(auth_sessions_router)
app.include_router(book_generation_router)
app.include_router(generation_jobs_router)
app.include_router(staff_router)
app.include_router(conference_sync_router)
app.include_router(invitations_router)
app.include_router(observability_router)
app.include_router(subscriptions_router)
app.include_router(subscriptions_admin_router)
# DEVELOPMENT-ONLY payment simulator: the routes do not exist outside development and test. Each
# request also checks MOCK_PAYMENTS_ENABLED again (app/mock_payments.py).
if settings.app_environment.strip().lower() in MOCK_PAYMENT_ENVIRONMENTS:
    from app.mock_payments import router as mock_payments_router

    app.include_router(mock_payments_router)

# Request IDs, access log and unhandled-error tracking. Registered before security_headers so that
# middleware wraps it and the generic 500 response also gets the hardening headers.
app.middleware("http")(request_context)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """Baseline hardening for every API response (JSON and file downloads alike)."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    if not request.url.path.startswith(("/docs", "/redoc")):  # the development-only API docs need scripts
        response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    # Responses carry tenant data and tokens: never store them in shared or browser caches.
    response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.exception_handler(RequestValidationError)
async def validation_error_response(
    _: Request, exc: RequestValidationError
) -> JSONResponse:
    errors = exc.errors()
    for error in errors:
        error.pop("input", None)
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"detail": jsonable_encoder(errors)},
    )


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    """Liveness probe. Intentionally does not touch the database."""
    return {"status": "ok"}


@app.post(
    "/auth/register",
    response_model=TokenResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["auth"],
)
def register(payload: RegisterRequest, request: Request, response: Response, db: DbSession) -> TokenResponse:
    """Local-development bootstrap: creates one university and its owner account.

    This endpoint exists only so a developer can create the first tenant. It must be
    replaced by an invitation/SSO flow before any production deployment.
    """
    if settings.app_environment != "development" or not settings.public_registration_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Public registration is disabled",
        )

    email = payload.email.lower()
    email_taken = db.scalar(select(User.id).where(User.email == email))
    slug_taken = db.scalar(select(University.id).where(University.slug == payload.university_slug))
    if email_taken is not None or slug_taken is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or university slug already exists",
        )

    university = University(name=payload.university_name, slug=payload.university_slug)
    user = User(email=email, password_hash=hash_password(payload.password))
    db.add_all([university, user])
    db.flush()

    db.add(Membership(university_id=university.id, user_id=user.id, role=Role.OWNER.value))
    db.add(
        AuditEvent(
            university_id=university.id,
            actor_user_id=user.id,
            action="university.bootstrap",
            entity_type="university",
            entity_id=university.id,
            details={"development_only": True},
        )
    )
    db.commit()
    return token_response(request, response, create_access_token(user.id, user.token_version))


def login_failure(user: User | None, password_ok: bool) -> dict[str, str] | str:
    """The 401 answer to a failed sign-in.

    By default it names the field that is wrong, so the sign-in page can show the message under the
    email or the password box. That tells a caller whether an email has an account; the failed-attempt
    limits above still apply to every answer. LOGIN_SEPARATE_ERRORS=false restores one generic answer.
    """
    if not get_settings().login_separate_errors:
        return "Invalid email or password"
    if user is None:
        return {"message": "No account uses this email address. Check it for typos.", "field": "email"}
    if not password_ok:
        return {"message": "Wrong password. Try again or reset it.", "field": "password"}
    return {"message": "This account is turned off. Ask your university's owner to turn it back on.", "field": "email"}


@app.post("/auth/login", response_model=TokenResponse, tags=["auth"])
def login(payload: LoginRequest, request: Request, response: Response, db: DbSession) -> TokenResponse:
    email = payload.email.lower()
    ip = client_ip(request)
    account_key = f"{email}|{ip}"
    limits = limiters()
    wait = max(limits.login_account.retry_after(account_key), limits.login_ip.retry_after(ip))
    if wait:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed sign-in attempts. Try again later.",
            headers={"Retry-After": str(wait)},
        )
    user = db.scalar(select(User).where(User.email == email))
    # Always run one bcrypt check so an unknown email takes as long as a wrong password.
    password_ok = verify_password(payload.password, user.password_hash if user is not None else dummy_password_hash())
    if user is None or not user.is_active or not password_ok:
        limits.login_account.record_failure(account_key)
        limits.login_ip.record_failure(ip)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=login_failure(user, password_ok))
    limits.login_account.reset(account_key)
    has_membership = db.scalar(select(Membership.id).where(Membership.user_id == user.id))
    if has_membership is None and not user.is_platform_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No university membership",
        )
    if not user.is_platform_admin:
        resolve_current_membership(user, db)
    return token_response(request, response, create_access_token(user.id, user.token_version))


@app.get("/auth/me", response_model=MeResponse, tags=["auth"])
def me(db: DbSession, user: User = Depends(current_user)) -> MeResponse:
    if user.is_platform_admin:
        return MeResponse(
            user_id=user.id,
            email=user.email,
            is_platform_admin=True,
        )
    membership = resolve_current_membership(user, db)
    return MeResponse(
        user_id=user.id,
        email=user.email,
        is_platform_admin=False,
        university_id=membership.university_id,
        university_name=membership.university.name,
        organization_code=membership.university.organization_code,
        role=membership.role,
    )


def _extract_conference_detail(conference: Conference) -> UniversityConferenceDetailResponse:
    source_payload = conference.source_payload

    def source_value(*keys: str) -> str | None:
        if not isinstance(source_payload, dict):
            return None
        normalized = {key.casefold(): value for key, value in source_payload.items() if isinstance(key, str)}
        for key in keys:
            value = normalized.get(key.casefold())
            if isinstance(value, (str, int, float)) and not isinstance(value, bool):
                text = str(value).strip()
                if text:
                    return text
        return None

    return UniversityConferenceDetailResponse(
        **ConferenceResponse.model_validate(conference).model_dump(),
        organization=source_value("organization", "organization_name", "institution", "institution_name", "org"),
        location=source_value("location", "venue"),
        dates=source_value("dates", "date_range", "conference_dates"),
        start_date=source_value("start_date", "date_start"),
        end_date=source_value("end_date", "date_end"),
    )


@app.get("/conferences", response_model=list[UniversityConferenceDetailResponse], tags=["conferences"])
def list_conferences(
    db: DbSession,
    current: CurrentMembership = Depends(current_membership),
) -> list[UniversityConferenceDetailResponse]:
    """List conferences for the caller's university only.

    The tenant filter is applied server-side from the authenticated membership; it is
    never taken from a query parameter or request body.
    """
    statement = (
        select(Conference)
        .where(
            Conference.university_id == current.membership.university_id,
            Conference.is_active.is_(True),
        )
        .order_by(Conference.year.desc(), Conference.title)
    )
    return [_extract_conference_detail(conf) for conf in db.scalars(statement)]


@app.get(
    "/conferences/{conference_id}",
    response_model=UniversityConferenceDetailResponse,
    tags=["conferences"],
)
def get_conference(
    conference_id: str,
    db: DbSession,
    current: CurrentMembership = Depends(current_membership),
) -> UniversityConferenceDetailResponse:
    """Fetch one conference, scoped to the caller's university.

    A record owned by another tenant returns 404 (not 403) so the endpoint cannot be
    used to probe for the existence of other universities' identifiers.
    """
    statement = select(Conference).where(
        Conference.id == conference_id,
        Conference.university_id == current.membership.university_id,
        Conference.is_active.is_(True),
    )
    conference = db.scalar(statement)
    if conference is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conference not found")

    return _extract_conference_detail(conference)


@app.get("/audit-events", response_model=list[AuditEventResponse], tags=["audit"])
def list_audit_events(
    db: DbSession,
    current: CurrentMembership = Depends(require_roles(Role.OWNER)),
) -> list[AuditEventResponse]:
    """Owners only. The role check runs in a server-side dependency, never in the UI."""
    statement = (
        select(AuditEvent)
        .where(AuditEvent.university_id == current.membership.university_id)
        .order_by(AuditEvent.created_at.desc())
        .limit(100)
    )
    return [AuditEventResponse.model_validate(event) for event in db.scalars(statement)]
