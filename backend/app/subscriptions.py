"""Annual subscriptions: public plans, paid registration, Razorpay checkout and verification.

Flow
----
1. ``GET  /subscriptions/plans``                 public plans (prices come from the database).
2. ``POST /subscriptions/registrations``         saves the organization's details as a registration
   request (the same table as the admin-reviewed flow, with ``flow='subscription'``) and returns a
   private access key. Nothing is activated yet. A "continue your registration" link is emailed.
3. ``POST /subscriptions/registrations/checkout`` creates (or reuses) a gateway order for the amount
   stored on the plan, never an amount sent by the browser.
4. Payment is confirmed only by the backend, by either
   * ``POST /subscriptions/payments/verify``: the checkout signature is checked AND the payment is
     fetched from Razorpay's API, or
   * ``POST /subscriptions/payments/razorpay/webhook``: the webhook signature is checked and the
     event id is recorded so a retried delivery is not processed twice.
   Both call ``settle()``, which locks the payment row, checks order, status, amount and currency,
   and activates the organization exactly once.
5. Activation creates the university (organization), its owner account without a usable password,
   the annual subscription and an organization ID, then emails a time-limited "set your password"
   link. That link reuses the password-reset tokens and ``POST /auth/reset-password``.

Problems that need a person (amount mismatch, a second payment after activation) are recorded on
the payment, alerted to operators and never activate anything.

Development only: with MOCK_PAYMENTS_ENABLED=true in development or test, the provider is the payment
simulator (app/payments/mock.py, endpoints in app/mock_payments.py). Its records have provider='mock'
and are labelled TEST / MOCK PAYMENT everywhere; the Razorpay paths below refuse them.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import payments
from app.config import get_settings
from app.dependencies import DbSession, require_platform_admin
from app.mailer import send_email
from app.models import (
    AuditEvent,
    Membership,
    PasswordResetToken,
    Payment,
    PaymentEvent,
    RegistrationStatus,
    Role,
    Subscription,
    SubscriptionPlan,
    University,
    UniversityRegistrationRequest,
    User,
)
from app.observability import alert, logger, mask_email
from app.payments import MOCK_LABEL, MOCK_PROVIDER, GatewayError, GatewayPayment, PaymentsNotConfigured
from app.rate_limit import AttemptLimiter, client_ip, limiters
from app.security import hash_password
from app.university_registration import _enforce_rate_limit, slugify

router = APIRouter(prefix="/subscriptions", tags=["subscriptions"])
admin_router = APIRouter(prefix="/platform-admin", tags=["platform-admin"])
PlatformAdmin = Annotated[User, Depends(require_platform_admin())]
NOT_FOUND = "Registration not found. Open the link from your registration email again."
ORDER_REUSE_HOURS = 12
_resend_limit = AttemptLimiter(3, 3600, 3600)  # activation emails per registration per hour


def get_provider() -> payments.PaymentProvider:  # indirection so tests can plug in a fake gateway transport
    return payments.get_provider()


def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _site(path: str) -> str:
    return f"{get_settings().frontend_origin.rstrip('/')}{path}"


# ------------------------------------------------------------------------------ schemas


class RegistrationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_code: str = Field(min_length=1, max_length=50)
    organization_type: Literal["university", "independent_organizer"]
    organization_name: str = Field(min_length=2, max_length=255)
    contact_name: str = Field(min_length=2, max_length=255)
    designation: str = Field(min_length=2, max_length=255)
    official_email: EmailStr = Field(max_length=320)
    phone: str = Field(min_length=6, max_length=40)
    website: str | None = Field(default=None, max_length=500)
    address: str = Field(min_length=5, max_length=1000)

    @field_validator("organization_name", "contact_name", "designation", "address")
    @classmethod
    def tidy(cls, value: str) -> str:
        value = " ".join(value.split())
        if len(value) < 2:
            raise ValueError("Must contain at least two non-whitespace characters")
        return value

    @field_validator("phone")
    @classmethod
    def phone_digits(cls, value: str) -> str:
        value = value.strip()
        if not re.fullmatch(r"\+?[0-9 ()\-]{6,40}", value) or len(re.sub(r"\D", "", value)) < 6:
            raise ValueError("Enter a phone number with at least 6 digits, for example +91 98765 43210")
        return value

    @field_validator("website")
    @classmethod
    def website_url(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        value = value.strip()
        if not re.match(r"^https?://", value, re.I):
            value = "https://" + value
        if not re.fullmatch(r"https?://[^\s/$.?#][^\s]*\.[^\s]{2,}", value, re.I):
            raise ValueError("Enter a web address such as https://www.example.edu")
        return value


class AccessIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=10, max_length=36)
    access_key: str = Field(min_length=20, max_length=100)


class VerifyIn(AccessIn):
    razorpay_order_id: str = Field(min_length=1, max_length=100)
    razorpay_payment_id: str = Field(min_length=1, max_length=100)
    razorpay_signature: str = Field(min_length=1, max_length=200)


class PlanUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=2, max_length=100)
    summary: str | None = Field(default=None, max_length=500)
    price_minor: int | None = Field(default=None, ge=100)
    duration_months: int | None = Field(default=None, ge=1, le=60)
    features: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(default=None, max_length=20)
    limits: dict[str, int | None] | None = None
    is_placeholder: bool | None = None
    is_active: bool | None = None
    is_featured: bool | None = None
    sort_order: int | None = None


# ------------------------------------------------------------------------------ presenters


def plan_dict(plan: SubscriptionPlan) -> dict:
    return {
        "code": plan.code,
        "name": plan.name,
        "summary": plan.summary,
        "price_minor": plan.price_minor,
        "currency": plan.currency,
        "duration_months": plan.duration_months,
        "features": list(plan.features or []),
        "limits": dict(plan.limits or {}),
        "is_placeholder": plan.is_placeholder,
        "is_featured": plan.is_featured,
    }


def _latest_payment(db: Session, registration: UniversityRegistrationRequest) -> Payment | None:
    return db.scalar(
        select(Payment).where(Payment.registration_id == registration.id).order_by(Payment.created_at.desc(), Payment.id.desc()).limit(1)
    )


def status_dict(db: Session, registration: UniversityRegistrationRequest) -> dict:
    plan = db.get(SubscriptionPlan, registration.plan_id) if registration.plan_id else None
    paid = db.scalar(select(Payment).where(Payment.registration_id == registration.id, Payment.status == "paid").limit(1))
    payment = paid or _latest_payment(db, registration)
    issue = db.scalar(select(Payment.id).where(Payment.registration_id == registration.id, Payment.status.in_(("amount_mismatch", "needs_refund"))).limit(1))
    university = db.get(University, registration.university_id) if registration.university_id else None
    subscription = db.scalar(select(Subscription).where(Subscription.payment_id == paid.id)) if paid else None
    if registration.status == RegistrationStatus.APPROVED.value and paid:
        state = "activated"
    elif issue:
        state = "payment_issue"
    elif payment is not None and payment.status == "failed":
        state = "payment_failed"
    else:
        state = "awaiting_payment"
    return {
        "reference": registration.id,
        "state": state,
        "organization_name": registration.university_name,
        "organization_type": registration.organization_type,
        "contact_email": registration.contact_email,
        "plan": plan_dict(plan) if plan else None,
        "payment": None
        if payment is None
        else {
            "status": payment.status,
            "provider": payment.provider,
            # Simulated by the development payment simulator: no gateway, no money.
            "is_mock": payment.provider == MOCK_PROVIDER,
            "transaction_reference": payment.provider_payment_id,
            "order_reference": payment.provider_order_id,
            "amount_minor": payment.amount_minor,
            "currency": payment.currency,
            "failure_reason": payment.failure_reason,
            "verified_at": payment.verified_at.isoformat() if payment.verified_at else None,
        },
        "organization_code": university.organization_code if university else None,
        "subscription": None
        if subscription is None
        else {"starts_at": _aware(subscription.starts_at).isoformat(), "ends_at": _aware(subscription.ends_at).isoformat(), "status": subscription.status},
        "activation_email_status": registration.activation_email_status,
    }


# ------------------------------------------------------------------------------ access


def _registration(db: Session, payload: AccessIn, request: Request) -> UniversityRegistrationRequest:
    ip = client_ip(request)
    limits = limiters()
    wait = limits.reset_guess.retry_after(f"reg|{ip}")
    if wait:
        raise HTTPException(status_code=429, detail="Too many attempts. Try again later.", headers={"Retry-After": str(wait)})
    registration = db.get(UniversityRegistrationRequest, payload.reference, populate_existing=True)
    if (
        registration is None
        or registration.flow != "subscription"
        or not registration.access_key_hash
        or not secrets.compare_digest(registration.access_key_hash, _digest(payload.access_key))
    ):
        limits.reset_guess.record_failure(f"reg|{ip}")
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return registration


def _send_logged(to: str, subject: str, body: str) -> bool:
    try:
        return send_email(to, subject, body)
    except Exception:  # never let an email problem break the payment flow
        logger.exception("email failed", extra={"to": mask_email(to)})
        return False


def _continue_email(to: str, name: str, reference: str, key: str) -> None:
    link = _site(f"/university/register/payment?ref={reference}&key={key}")
    _send_logged(
        to,
        "Continue your ConferenceBookManager registration",
        f"Thank you for registering {name}.\n\n"
        f"Use this private link to complete payment, retry a payment or check the status of your registration:\n{link}\n\n"
        "Keep this link to yourself. If you did not register, you can ignore this email.",
    )


# ------------------------------------------------------------------------------ public endpoints


@router.get("/plans")
def list_plans(db: DbSession) -> dict:
    settings = get_settings()
    plans = db.scalars(select(SubscriptionPlan).where(SubscriptionPlan.is_active.is_(True)).order_by(SubscriptionPlan.sort_order, SubscriptionPlan.name))
    try:
        provider = get_provider()
        payments_enabled, test_mode, mock_mode = True, provider.is_test_mode, provider.name == MOCK_PROVIDER
    except PaymentsNotConfigured:
        payments_enabled, test_mode, mock_mode = False, False, False
    return {
        "plans": [plan_dict(plan) for plan in plans],
        "payments_enabled": payments_enabled,
        "test_mode": test_mode,
        "mock_mode": mock_mode,
        "support_email": settings.support_email.strip() or None,
    }


@router.post("/registrations", status_code=status.HTTP_201_CREATED, response_model=None)
def register(payload: RegistrationIn, request: Request, background: BackgroundTasks, db: DbSession) -> dict | JSONResponse:
    _enforce_rate_limit(client_ip(request))
    plan = db.scalar(select(SubscriptionPlan).where(SubscriptionPlan.code == payload.plan_code, SubscriptionPlan.is_active.is_(True)))
    if plan is None:
        raise HTTPException(status_code=422, detail=[{"loc": ["body", "plan_code"], "msg": "Choose one of the available plans.", "type": "value_error"}])
    email = str(payload.official_email).lower()
    if db.scalar(select(User.id).where(func.lower(User.email) == email)) is not None:
        raise HTTPException(
            status_code=409,
            detail="This email already has a ConferenceBookManager account. Sign in, or use “Forgot password” to get back in.",
        )
    waiting = db.scalar(
        select(UniversityRegistrationRequest).where(
            func.lower(UniversityRegistrationRequest.contact_email) == email,
            UniversityRegistrationRequest.flow == "subscription",
            UniversityRegistrationRequest.status == RegistrationStatus.AWAITING_PAYMENT.value,
        )
    )
    if waiting is not None:
        # Do not create a second organization. Send the private link to the official email instead,
        # so only its owner can continue (and see the earlier details).
        key = secrets.token_urlsafe(32)
        waiting.access_key_hash = _digest(key)
        db.commit()
        background.add_task(_continue_email, email, waiting.university_name, waiting.id, key)
        # Returned (not raised) so the email task attached to the response still runs.
        return JSONResponse(
            status_code=409,
            content={"detail": "A registration for this email is already waiting for payment. We have emailed a link to continue it."},
            background=background,
        )
    key = secrets.token_urlsafe(32)
    registration = UniversityRegistrationRequest(
        flow="subscription",
        status=RegistrationStatus.AWAITING_PAYMENT.value,
        university_name=payload.organization_name,
        requested_slug=slugify(payload.organization_name),
        organization_type=payload.organization_type,
        contact_name=payload.contact_name,
        contact_email=email,
        designation=payload.designation,
        phone=payload.phone,
        website=payload.website,
        address=payload.address,
        plan_id=plan.id,
        access_key_hash=_digest(key),
        password_hash=None,
    )
    db.add(registration)
    db.commit()
    background.add_task(_continue_email, email, registration.university_name, registration.id, key)
    return {"reference": registration.id, "access_key": key, "status": status_dict(db, registration)}


@router.post("/registrations/status")
def registration_status(payload: AccessIn, request: Request, db: DbSession) -> dict:
    return status_dict(db, _registration(db, payload, request))


@router.post("/registrations/checkout")
def checkout(payload: AccessIn, request: Request, db: DbSession) -> dict:
    registration = _registration(db, payload, request)
    if registration.status == RegistrationStatus.APPROVED.value:
        raise HTTPException(status_code=409, detail="This registration is already paid and active.")
    if registration.status != RegistrationStatus.AWAITING_PAYMENT.value:
        raise HTTPException(status_code=409, detail="This registration can no longer be paid. Register again or contact support.")
    if db.scalar(select(Payment.id).where(Payment.registration_id == registration.id, Payment.status.in_(("amount_mismatch", "needs_refund")))):
        raise HTTPException(status_code=409, detail="A payment for this registration needs to be checked by our team. Please contact support.")
    plan = db.get(SubscriptionPlan, registration.plan_id) if registration.plan_id else None
    if plan is None or not plan.is_active:
        raise HTTPException(status_code=409, detail="The selected plan is no longer offered. Register again with another plan.")
    try:
        provider = get_provider()
    except PaymentsNotConfigured as exc:
        raise HTTPException(status_code=503, detail="Online payment is not available yet. Your registration is saved; please try again later.") from exc
    if plan.is_placeholder and not provider.is_test_mode:
        raise HTTPException(status_code=409, detail="This plan's price has not been confirmed yet, so it cannot be paid online. Please contact us.")

    since = _now() - timedelta(hours=ORDER_REUSE_HOURS)
    payment = db.scalar(
        select(Payment)
        .where(
            Payment.registration_id == registration.id,
            # Never hand a simulated order to Razorpay Checkout, or a Razorpay order to the simulator.
            Payment.provider == provider.name,
            Payment.status.in_(("created", "failed")),
            Payment.amount_minor == plan.price_minor,
            Payment.currency == plan.currency,
            Payment.created_at >= since,
        )
        .order_by(Payment.created_at.desc())
        .limit(1)
    )
    if payment is None:
        try:
            order = provider.create_order(
                amount_minor=plan.price_minor,
                currency=plan.currency,
                receipt=f"reg_{registration.id[:30]}",
                notes={"registration": registration.id, "plan": plan.code},
            )
        except GatewayError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        if order.amount_minor != plan.price_minor or order.currency != plan.currency:
            alert("payment-order-mismatch", f"Gateway order {order.order_id} amount differs from plan {plan.code}.")
            raise HTTPException(status_code=502, detail="The payment gateway returned an unexpected amount. Nothing was charged.")
        payment = Payment(
            registration_id=registration.id,
            plan_id=plan.id,
            provider=provider.name,
            environment=get_settings().app_environment.strip().lower()[:20],
            provider_order_id=order.order_id,
            amount_minor=plan.price_minor,
            currency=plan.currency,
            status="created",
        )
        db.add(payment)
        db.commit()
    return {
        "provider": provider.name,
        "key_id": provider.public_key,
        "test_mode": provider.is_test_mode,
        "mock": provider.name == MOCK_PROVIDER,
        "order_id": payment.provider_order_id,
        "amount_minor": payment.amount_minor,
        "currency": payment.currency,
        "description": f"{plan.name} plan, {plan.duration_months} months",
        "prefill": {"name": registration.contact_name, "email": registration.contact_email, "contact": registration.phone or ""},
    }


@router.post("/payments/verify")
def verify_payment(payload: VerifyIn, request: Request, background: BackgroundTasks, db: DbSession) -> dict:
    registration = _registration(db, payload, request)
    payment = db.scalar(select(Payment).where(Payment.provider_order_id == payload.razorpay_order_id, Payment.registration_id == registration.id))
    if payment is None:
        raise HTTPException(status_code=404, detail="This payment does not belong to the registration.")
    try:
        provider = get_provider()
    except PaymentsNotConfigured as exc:
        raise HTTPException(status_code=503, detail="Online payment is not available right now.") from exc
    if payment.provider == MOCK_PROVIDER or provider.name == MOCK_PROVIDER:
        raise HTTPException(status_code=409, detail="TEST / MOCK payments are completed with the development payment simulator, not Razorpay verification.")
    if payment.provider != provider.name:
        raise HTTPException(status_code=409, detail="This payment was not made through the current payment provider.")
    # The signature is computed from the order id WE stored, not one supplied by the browser.
    if not provider.verify_checkout_signature(order_id=payment.provider_order_id, payment_id=payload.razorpay_payment_id, signature=payload.razorpay_signature):
        logger.warning("payment signature mismatch", extra={"registration": registration.id})
        raise HTTPException(status_code=400, detail="The payment could not be verified. You have not been charged twice; if money left your account, it will be confirmed automatically or refunded.")
    try:
        gateway_payment = provider.fetch_payment(payload.razorpay_payment_id)
    except GatewayError:
        # The webhook will confirm it; the page keeps checking.
        return {"outcome": "pending", "status": status_dict(db, registration)}
    outcome = settle(db, payment, gateway_payment, via="checkout", background=background)
    db.commit()
    db.refresh(registration)
    return {"outcome": outcome, "status": status_dict(db, registration)}


@router.post("/payments/razorpay/webhook")
async def razorpay_webhook(
    request: Request,
    background: BackgroundTasks,
    db: DbSession,
    x_razorpay_signature: Annotated[str | None, Header()] = None,
    x_razorpay_event_id: Annotated[str | None, Header()] = None,
) -> dict:
    body = await request.body()
    try:
        provider = get_provider()
        event = provider.parse_webhook(body=body, signature=x_razorpay_signature, event_id=x_razorpay_event_id)
    except PaymentsNotConfigured as exc:
        raise HTTPException(status_code=503, detail="Payments are not configured.") from exc
    except ValueError as exc:
        logger.warning("rejected webhook", extra={"reason": str(exc)})
        raise HTTPException(status_code=400, detail="Invalid webhook signature.") from exc

    record = PaymentEvent(provider=provider.name, event_id=event.event_id, event_type=event.event_type, outcome="received")
    db.add(record)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        return {"status": "duplicate"}

    payment = None
    if event.payment and event.payment.order_id:
        payment = db.scalar(select(Payment).where(Payment.provider_order_id == event.payment.order_id, Payment.provider == provider.name))
    if payment is None:
        record.outcome = "unknown_order" if event.payment else "ignored"
    elif event.event_type in ("payment.captured", "order.paid"):
        record.payment_id = payment.id
        record.outcome = settle(db, payment, event.payment, via="webhook", background=background)
    elif event.event_type == "payment.failed":
        record.payment_id = payment.id
        record.outcome = settle(db, payment, event.payment, via="webhook", background=background)
    else:
        record.payment_id = payment.id
        record.outcome = "ignored"
    db.commit()
    return {"status": "ok", "outcome": record.outcome}


@router.post("/registrations/resend-activation")
def resend_activation(payload: AccessIn, request: Request, background: BackgroundTasks, db: DbSession) -> dict:
    registration = _registration(db, payload, request)
    if registration.status != RegistrationStatus.APPROVED.value or not registration.university_id:
        raise HTTPException(status_code=409, detail="The account is not active yet, so there is no activation email to send.")
    wait = _resend_limit.retry_after(registration.id)
    if wait:
        raise HTTPException(status_code=429, detail="Activation emails were sent recently. Please wait before asking again.", headers={"Retry-After": str(wait)})
    _resend_limit.record_failure(registration.id)
    user = db.scalar(select(User).where(func.lower(User.email) == registration.contact_email.lower()))
    if user is None:
        raise HTTPException(status_code=409, detail="The account could not be found. Please contact support.")
    simulated = db.scalar(
        select(Payment.id).where(Payment.registration_id == registration.id, Payment.status == "paid", Payment.provider == MOCK_PROVIDER).limit(1)
    )
    _issue_activation(db, registration, user, background, simulated=simulated is not None)
    db.commit()
    return status_dict(db, registration)


# ------------------------------------------------------------------------------ settlement


def _lock(db: Session, model, identifier: str):
    statement = select(model).where(model.id == identifier)
    if db.get_bind().dialect.name == "postgresql":
        statement = statement.with_for_update()
    return db.execute(statement.execution_options(populate_existing=True)).scalar_one()


def _organization_code(db: Session) -> str:
    alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"  # no 0/O or 1/I
    year = _now().strftime("%y")
    for _ in range(20):
        code = f"CBM-{year}-" + "".join(secrets.choice(alphabet) for _ in range(6))
        if db.scalar(select(University.id).where(University.organization_code == code)) is None:
            return code
    raise RuntimeError("could not allocate an organization code")


def _unique_slug(db: Session, base: str) -> str:
    slug, number = base, 1
    while db.scalar(select(University.id).where(University.slug == slug)) is not None:
        number += 1
        suffix = f"-{number}"
        slug = base[: 100 - len(suffix)] + suffix
    return slug


def _add_months(moment: datetime, months: int) -> datetime:
    month = moment.month - 1 + months
    year = moment.year + month // 12
    month = month % 12 + 1
    days = [31, 29 if year % 4 == 0 and (year % 100 != 0 or year % 400 == 0) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
    return moment.replace(year=year, month=month, day=min(moment.day, days))


def _send_activation(
    bind: Engine, registration_id: str, to: str, organization: str, code: str, link: str, hours: int, simulated: bool = False
) -> None:
    received = (
        f"{MOCK_LABEL} received (development payment simulator: no money was charged and this is not a Razorpay payment)."
        if simulated
        else "Payment received."
    )
    delivered = _send_logged(
        to,
        f"[{MOCK_LABEL}] Your ConferenceBookManager account is ready: set your password"
        if simulated
        else "Your ConferenceBookManager account is ready: set your password",
        f"{received} {organization} is now registered on ConferenceBookManager.\n\n"
        f"Organization ID: {code}\n\n"
        f"Set your password within {hours} hours using this one-time link:\n{link}\n\n"
        "After that, sign in with this email address. For security we never send passwords by email.\n"
        "If the link has expired, open your registration status page and choose “Send the activation email again”.",
    )
    outcome = "sent" if delivered else ("not_configured" if not get_settings().smtp_host else "failed")
    with Session(bind=bind) as session:
        session.execute(
            update(UniversityRegistrationRequest).where(UniversityRegistrationRequest.id == registration_id).values(activation_email_status=outcome)
        )
        session.commit()
    if outcome != "sent":
        alert("activation-email", f"Activation email for registration {registration_id} was not delivered ({outcome}).")


def _issue_activation(
    db: Session, registration: UniversityRegistrationRequest, user: User, background: BackgroundTasks, *, simulated: bool = False
) -> None:
    settings = get_settings()
    now = _now()
    db.execute(update(PasswordResetToken).where(PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None)).values(used_at=now))
    token = secrets.token_urlsafe(32)
    db.add(PasswordResetToken(user_id=user.id, token_hash=_digest(token), expires_at=now + timedelta(hours=settings.activation_link_hours)))
    registration.activation_email_status = "pending"
    university = db.get(University, registration.university_id)
    background.add_task(
        _send_activation,
        db.get_bind(),
        registration.id,
        user.email,
        registration.university_name,
        university.organization_code if university else "",
        _site(f"/activate?token={token}"),
        settings.activation_link_hours,
        simulated,
    )


def settle(db: Session, payment: Payment, gateway: GatewayPayment | None, *, via: str, background: BackgroundTasks) -> str:
    """Apply a gateway-confirmed payment state. Idempotent; never trusts the browser."""
    payment = _lock(db, Payment, payment.id)
    if gateway is None:
        return "no_payment_data"
    if gateway.order_id != payment.provider_order_id:
        logger.warning("payment order mismatch", extra={"payment": payment.id})
        return "order_mismatch"
    if payment.status == "paid":
        if gateway.payment_id != payment.provider_payment_id and gateway.status == "captured":
            alert("payment-second-capture", f"Order {payment.provider_order_id} received a second captured payment {gateway.payment_id}; refund it.")
            return "needs_refund"
        return "already_paid"
    if payment.status in ("amount_mismatch", "needs_refund"):
        return payment.status
    if gateway.status == "failed":
        payment.status = "failed"
        payment.failure_reason = (gateway.error_description or "The payment was declined.")[:500]
        return "failed"
    if gateway.status != "captured":
        return "pending"
    payment.provider_payment_id = gateway.payment_id
    payment.verified_via = via
    payment.verified_at = _now()
    if gateway.amount_minor != payment.amount_minor or gateway.currency.upper() != payment.currency.upper():
        payment.status = "amount_mismatch"
        payment.failure_reason = f"Gateway reported {gateway.amount_minor} {gateway.currency}; expected {payment.amount_minor} {payment.currency}."
        alert("payment-amount-mismatch", f"Payment {gateway.payment_id} amount/currency mismatch on order {payment.provider_order_id}.")
        return "amount_mismatch"

    registration = _lock(db, UniversityRegistrationRequest, payment.registration_id)
    email = registration.contact_email.lower()
    if registration.status == RegistrationStatus.APPROVED.value or db.scalar(select(User.id).where(func.lower(User.email) == email)):
        payment.status = "needs_refund"
        payment.failure_reason = "The organization was already activated by another payment."
        alert("payment-duplicate", f"Duplicate payment {gateway.payment_id} for registration {registration.id}; refund it.")
        return "needs_refund"

    plan = db.get(SubscriptionPlan, payment.plan_id) if payment.plan_id else None
    university = University(
        name=registration.university_name,
        slug=_unique_slug(db, registration.requested_slug or slugify(registration.university_name)),
        is_active=True,
        organization_type=registration.organization_type,
        organization_code=_organization_code(db),
    )
    db.add(university)
    db.flush()
    # No usable password: the owner chooses one through the activation link.
    owner = User(email=email, password_hash=hash_password(secrets.token_urlsafe(48)))
    db.add(owner)
    db.flush()
    db.add(Membership(university_id=university.id, user_id=owner.id, role=Role.OWNER.value))
    starts = _now()
    db.add(
        Subscription(
            university_id=university.id,
            plan_id=payment.plan_id,
            payment_id=payment.id,
            status="active",
            starts_at=starts,
            ends_at=_add_months(starts, plan.duration_months if plan else 12),
        )
    )
    payment.status = "paid"
    payment.university_id = university.id
    registration.status = RegistrationStatus.APPROVED.value
    registration.university_id = university.id
    registration.reviewed_at = starts
    db.add(
        AuditEvent(
            university_id=university.id,
            actor_user_id=None,
            action="subscription.activated",
            entity_type="payment",
            entity_id=payment.id,
            details={
                "plan": plan.code if plan else None,
                "amount_minor": payment.amount_minor,
                "currency": payment.currency,
                "via": via,
                "provider": payment.provider,
                "simulated": payment.provider == MOCK_PROVIDER,
            },
        )
    )
    db.flush()
    _issue_activation(db, registration, owner, background, simulated=payment.provider == MOCK_PROVIDER)
    if payment.provider == MOCK_PROVIDER:
        logger.warning("organization activated after a TEST / MOCK payment (development simulator)", extra={"registration": registration.id})
    else:
        logger.info("organization activated after verified payment", extra={"registration": registration.id, "via": via})
    return "activated"


# ------------------------------------------------------------------------------ platform admin


def _admin_plan(plan: SubscriptionPlan) -> dict:
    return {**plan_dict(plan), "id": plan.id, "is_active": plan.is_active, "sort_order": plan.sort_order}


@admin_router.get("/subscription-plans")
def admin_plans(db: DbSession, _: PlatformAdmin) -> list[dict]:
    return [_admin_plan(plan) for plan in db.scalars(select(SubscriptionPlan).order_by(SubscriptionPlan.sort_order))]


@admin_router.patch("/subscription-plans/{plan_id}")
def update_plan(plan_id: str, payload: PlanUpdate, db: DbSession, _: PlatformAdmin) -> dict:
    plan = db.get(SubscriptionPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="Plan not found")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(plan, field, value)
    plan.updated_at = _now()
    db.commit()
    return _admin_plan(plan)


@admin_router.get("/payments")
def admin_payments(db: DbSession, _: PlatformAdmin) -> list[dict]:
    rows = db.execute(
        select(Payment, UniversityRegistrationRequest)
        .join(UniversityRegistrationRequest, UniversityRegistrationRequest.id == Payment.registration_id)
        .order_by(Payment.created_at.desc())
        .limit(200)
    ).all()
    return [
        {
            "id": payment.id,
            "organization_name": registration.university_name,
            "contact_email": registration.contact_email,
            "status": payment.status,
            "provider": payment.provider,
            "environment": payment.environment,
            "is_mock": payment.provider == MOCK_PROVIDER,
            "label": MOCK_LABEL if payment.provider == MOCK_PROVIDER else None,
            "amount_minor": payment.amount_minor,
            "currency": payment.currency,
            "order_reference": payment.provider_order_id,
            "transaction_reference": payment.provider_payment_id,
            "failure_reason": payment.failure_reason,
            "verified_via": payment.verified_via,
            "created_at": payment.created_at.isoformat() if payment.created_at else None,
            "verified_at": payment.verified_at.isoformat() if payment.verified_at else None,
        }
        for payment, registration in rows
    ]
