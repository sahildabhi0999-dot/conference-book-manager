"""DEVELOPMENT-ONLY mock payment mode ("TEST / MOCK PAYMENT").

Covers every simulated outcome (success, failure, cancel), activation after a simulated success, the
labels on every record, the separation from Razorpay, and the locks that keep the simulator out of
production: settings refuse it, the routes are not registered, and each request checks again.
No gateway credentials are used anywhere in this file.
"""

import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app import config, mock_payments, payments, subscriptions
from app.config import Settings, get_settings
from app.models import AuditEvent, Membership, Payment, PaymentEvent, Subscription, SubscriptionPlan, University, UniversityRegistrationRequest, User
from app.payments import MockPaymentProvider, RazorpayProvider
from app.university_registration import reset_rate_limiter
from test_subscriptions import FORM, KEY_ID, KEY_SECRET, WEBHOOK_SECRET, FakeRazorpay, _access, _register, _webhook

SIMULATE = "/subscriptions/mock-payments/simulate"
BACKEND = Path(__file__).resolve().parents[1]


@pytest.fixture()
def mock_mode(monkeypatch):
    monkeypatch.setenv("MOCK_PAYMENTS_ENABLED", "true")
    get_settings.cache_clear()
    reset_rate_limiter()
    yield
    get_settings.cache_clear()


@pytest.fixture()
def emails(monkeypatch):
    sent: list[tuple[str, str, str]] = []
    monkeypatch.setattr(subscriptions, "send_email", lambda to, subject, body: sent.append((to, subject, body)) or True)
    return sent


@pytest.fixture()
def plans(db):
    rows = [
        SubscriptionPlan(code="department", name="Department", summary="s", price_minor=2499900, currency="INR", duration_months=12, features=["a"], limits={}, is_placeholder=True, sort_order=1),
        SubscriptionPlan(code="institution", name="Institution", summary="s", price_minor=7499900, currency="INR", duration_months=12, features=["b"], limits={}, is_placeholder=False, sort_order=2),
    ]
    db.add_all(rows)
    db.commit()
    return {row.code: row for row in rows}


def _checkout(client, access):
    response = client.post("/subscriptions/registrations/checkout", json=access)
    assert response.status_code == 200, response.text
    return response.json()


def _simulate(client, access, order_id, outcome):
    return client.post(SIMULATE, json={**access, "order_id": order_id, "outcome": outcome})


# --------------------------------------------------------------------------- off by default / production locks


def test_mock_mode_is_off_by_default(client, plans, emails) -> None:
    assert get_settings().mock_payments_enabled is False
    data = client.get("/subscriptions/plans").json()
    assert data["mock_mode"] is False and data["payments_enabled"] is False  # no Razorpay keys either
    access = _access(_register(client).json())
    assert _simulate(client, access, "mock_order_x", "success").status_code == 404
    assert client.post("/subscriptions/registrations/checkout", json=access).status_code == 503


@pytest.mark.parametrize("environment", ["production", "Production", " production ", "staging", "prod", ""])
def test_settings_refuse_mock_mode_outside_development_and_test(environment) -> None:
    with pytest.raises(ValidationError, match="MOCK_PAYMENTS_ENABLED is for local development only"):
        Settings(app_environment=environment, mock_payments_enabled=True, jwt_secret="x" * 48)


@pytest.mark.parametrize("environment", ["development", "test", "Development"])
def test_settings_allow_mock_mode_in_development_and_test(environment) -> None:
    settings = Settings(app_environment=environment, mock_payments_enabled=True, jwt_secret="x" * 48)
    assert config.mock_payments_active(settings) is True


def test_every_request_checks_again_even_if_validation_was_bypassed(client, plans, emails, monkeypatch) -> None:
    # A settings object built without validation (it could not be loaded normally) that claims
    # production with the flag on: the simulator, the provider and the class all still refuse.
    rogue = Settings.model_construct(**{**get_settings().model_dump(), "app_environment": "production", "mock_payments_enabled": True})
    access = _access(_register(client).json())
    monkeypatch.setattr(mock_payments, "get_settings", lambda: rogue)
    monkeypatch.setattr(config, "get_settings", lambda: rogue)
    assert _simulate(client, access, "mock_order_x", "success").status_code == 404
    with pytest.raises(payments.PaymentsNotConfigured):
        payments.get_provider()  # falls through to Razorpay, which has no keys
    with pytest.raises(RuntimeError, match="only with MOCK_PAYMENTS_ENABLED"):
        MockPaymentProvider()


def _import_app(environment: str, mock: str | None) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if k not in ("MOCK_PAYMENTS_ENABLED", "APP_ENVIRONMENT")}
    env.update(
        APP_ENVIRONMENT=environment,
        JWT_SECRET="a-long-random-value-for-this-subprocess-only-0123456789",
        DATABASE_URL="sqlite+pysqlite:///:memory:",
        JOB_WORKER_ENABLED="false",
        PYTHONDONTWRITEBYTECODE="1",
    )
    if mock is not None:
        env["MOCK_PAYMENTS_ENABLED"] = mock
    code = (
        "from app.main import app\n"
        # The generated API schema lists every registered path (app.routes does not show included routers).
        "paths = sorted(app.openapi()['paths'])\n"
        "print('MOCK_ROUTES', [p for p in paths if 'mock' in p])\n"
        "print('SUBSCRIPTION_ROUTES', len([p for p in paths if p.startswith('/subscriptions')]))\n"
        # Someone calling the simulator by hand: 404 when it does not exist, 422 (empty body) when it does.
        "from fastapi.testclient import TestClient\n"
        "print('MANUAL_CALL', TestClient(app).post('/subscriptions/mock-payments/simulate', json={}).status_code)\n"
    )
    return subprocess.run([sys.executable, "-c", code], cwd=BACKEND, env=env, capture_output=True, text=True, timeout=120)


def test_a_production_api_has_no_simulator_routes_and_refuses_the_flag() -> None:
    production = _import_app("production", None)
    assert production.returncode == 0, production.stderr[-2000:]
    assert "MOCK_ROUTES []" in production.stdout
    assert re.search(r"SUBSCRIPTION_ROUTES [1-9]", production.stdout)  # the real subscription API is there
    assert "MANUAL_CALL 404" in production.stdout

    refused = _import_app("production", "true")
    assert refused.returncode != 0
    assert "MOCK_PAYMENTS_ENABLED is for local development only" in refused.stderr

    development = _import_app("development", "true")
    assert development.returncode == 0, development.stderr[-2000:]
    assert "MOCK_ROUTES ['/subscriptions/mock-payments/simulate']" in development.stdout
    assert "MANUAL_CALL 422" in development.stdout

    # Development without the flag: the path exists but every call is answered 404.
    off = _import_app("development", None)
    assert off.returncode == 0, off.stderr[-2000:]
    assert "MANUAL_CALL 404" in off.stdout


# --------------------------------------------------------------------------- the journey


def test_full_mock_journey_cancel_fail_succeed_activate_login(client, db, plans, emails, mock_mode) -> None:
    data = client.get("/subscriptions/plans").json()
    assert data["mock_mode"] is True and data["payments_enabled"] is True and data["test_mode"] is True

    created = _register(client)
    assert created.status_code == 201, created.text
    access = _access(created.json())
    assert created.json()["status"]["state"] == "awaiting_payment"

    order = _checkout(client, access)
    assert order["provider"] == "mock" and order["mock"] is True and order["test_mode"] is True
    assert order["key_id"] == ""  # no key of any kind
    assert order["order_id"].startswith("mock_order_") and order["amount_minor"] == 7499900 and order["currency"] == "INR"
    payment = db.scalar(select(Payment).where(Payment.provider_order_id == order["order_id"]))
    assert payment.provider == "mock" and payment.environment == "development" and payment.status == "created"

    # Cancelled: nothing changes on the server, the registration is kept.
    cancelled = _simulate(client, access, order["order_id"], "cancel")
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["outcome"] == "cancelled" and body["simulated"] is True and body["label"] == "TEST / MOCK PAYMENT"
    assert body["status"]["state"] == "awaiting_payment" and body["status"]["payment"]["status"] == "created"

    # Failed: shown as failed, clearly simulated, retry possible.
    failed = _simulate(client, access, order["order_id"], "failure").json()
    assert failed["outcome"] == "failed" and failed["status"]["state"] == "payment_failed"
    assert "TEST / MOCK PAYMENT" in failed["status"]["payment"]["failure_reason"]
    assert failed["status"]["payment"]["is_mock"] is True and failed["status"]["payment"]["provider"] == "mock"
    assert not db.scalar(select(University.id).where(University.name == FORM["organization_name"]))

    # Retry reuses the same simulated order, then succeeds and activates through settle().
    retry = _checkout(client, access)
    assert retry["order_id"] == order["order_id"]
    success = _simulate(client, access, order["order_id"], "success").json()
    assert success["outcome"] == "activated" and success["status"]["state"] == "activated"
    status = success["status"]
    assert status["payment"]["is_mock"] is True and status["payment"]["transaction_reference"].startswith("mock_pay_")
    assert not status["payment"]["transaction_reference"].startswith(("pay_", "rzp_"))
    assert re.fullmatch(r"CBM-\d\d-[2-9A-HJ-NP-Z]{6}", status["organization_code"])
    assert client.post("/subscriptions/registrations/status", json=access).json()["state"] == "activated"

    db.expire_all()
    payment = db.get(Payment, payment.id)
    assert payment.status == "paid" and payment.verified_via == "mock" and payment.provider == "mock" and payment.environment == "development"
    university = db.scalar(select(University).where(University.organization_code == status["organization_code"]))
    assert university is not None and university.is_active
    subscription = db.scalar(select(Subscription).where(Subscription.payment_id == payment.id))
    assert subscription.status == "active" and subscription.university_id == university.id
    owner = db.scalar(select(User).where(User.email == FORM["official_email"]))
    assert db.scalar(select(Membership.role).where(Membership.user_id == owner.id, Membership.university_id == university.id)) == "owner"
    audit = db.scalar(select(AuditEvent).where(AuditEvent.action == "subscription.activated", AuditEvent.entity_id == payment.id))
    assert audit.details["provider"] == "mock" and audit.details["simulated"] is True and audit.details["via"] == "mock"
    events = db.scalars(select(PaymentEvent).where(PaymentEvent.payment_id == payment.id).order_by(PaymentEvent.received_at)).all()
    assert sorted(e.event_type for e in events) == ["mock.checkout.cancelled", "mock.payment.captured", "mock.payment.failed"]
    assert all(e.provider == "mock" and e.event_id.startswith("mock_evt_") for e in events)

    # Activation email: labelled as a test payment, never claims Razorpay, no password in it.
    activation = [mail for mail in emails if "set your password" in mail[1]]
    assert len(activation) == 1
    subject, text = activation[0][1], activation[0][2]
    assert subject.startswith("[TEST / MOCK PAYMENT]") and "TEST / MOCK PAYMENT received" in text and "not a Razorpay payment" in text
    token = parse_qs(urlparse(re.search(r"https?://\S+/activate\?\S+", text).group(0)).query)["token"][0]
    assert client.post("/auth/reset-password", json={"token": token, "password": "Mock-Dean-Password-1"}).status_code == 200
    login = client.post("/auth/login", json={"email": FORM["official_email"], "password": "Mock-Dean-Password-1"})
    assert login.status_code == 200
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {login.json()['access_token']}"}).json()
    assert me["role"] == "owner" and me["university_id"] == university.id


def test_a_simulated_success_happens_once(client, db, plans, emails, mock_mode) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    assert _simulate(client, access, order["order_id"], "success").json()["outcome"] == "activated"
    for outcome in ("success", "failure", "cancel"):
        again = _simulate(client, access, order["order_id"], outcome)
        assert again.status_code == 409 and "already paid" in again.json()["detail"]
    assert client.post("/subscriptions/registrations/checkout", json=access).status_code == 409
    assert len(db.scalars(select(University).where(University.name == FORM["organization_name"])).all()) == 1
    assert len([mail for mail in emails if "set your password" in mail[1]]) == 1


def test_placeholder_priced_plans_can_be_simulated(client, plans, emails, mock_mode) -> None:
    access = _access(_register(client, plan_code="department").json())
    order = _checkout(client, access)
    assert order["amount_minor"] == 2499900
    assert _simulate(client, access, order["order_id"], "success").json()["status"]["state"] == "activated"


def test_resent_activation_email_keeps_the_test_label(client, plans, emails, mock_mode) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    _simulate(client, access, order["order_id"], "success")
    resent = client.post("/subscriptions/registrations/resend-activation", json=access)
    assert resent.status_code == 200, resent.text
    activation = [mail for mail in emails if "set your password" in mail[1]]
    assert len(activation) == 2 and all(mail[1].startswith("[TEST / MOCK PAYMENT]") for mail in activation)


# --------------------------------------------------------------------------- access and separation from Razorpay


def test_simulator_needs_the_private_key_its_own_order_and_a_known_outcome(client, plans, emails, mock_mode) -> None:
    first = _access(_register(client).json())
    second = _access(_register(client, official_email="registrar@moon.example.edu", organization_name="Moon College").json())
    order = _checkout(client, first)
    wrong_key = {**first, "access_key": "x" * 43}
    assert _simulate(client, wrong_key, order["order_id"], "success").status_code == 404
    assert _simulate(client, second, order["order_id"], "success").status_code == 404  # someone else's order
    assert _simulate(client, first, "mock_order_unknown", "success").status_code == 404
    assert _simulate(client, first, order["order_id"], "refund").status_code == 422
    response = client.post(SIMULATE, json={**first, "order_id": order["order_id"], "outcome": "success", "amount_minor": 1})
    assert response.status_code == 422  # the amount is never taken from the request
    assert client.post("/subscriptions/registrations/status", json=first).json()["state"] == "awaiting_payment"


def test_simulator_never_settles_a_razorpay_payment(client, db, plans, emails, mock_mode) -> None:
    access = _access(_register(client).json())
    registration = db.get(UniversityRegistrationRequest, access["reference"])
    db.add(Payment(registration_id=registration.id, plan_id=registration.plan_id, provider="razorpay", environment="development", provider_order_id="order_REAL0001", amount_minor=7499900, currency="INR", status="created"))
    db.commit()
    blocked = _simulate(client, access, "order_REAL0001", "success")
    assert blocked.status_code == 409 and "Only TEST / MOCK PAYMENTs can be simulated" in blocked.json()["detail"]
    db.expire_all()
    assert db.scalar(select(Payment.status).where(Payment.provider_order_id == "order_REAL0001")) == "created"
    # And checkout in mock mode creates its own simulated order instead of reusing the Razorpay one.
    assert _checkout(client, access)["order_id"].startswith("mock_order_")


def test_razorpay_paths_refuse_simulated_payments(client, db, plans, emails, monkeypatch) -> None:
    # Created in mock mode...
    monkeypatch.setenv("MOCK_PAYMENTS_ENABLED", "true")
    get_settings.cache_clear()
    reset_rate_limiter()
    access = _access(_register(client).json())
    order = _checkout(client, access)
    forged = {"razorpay_order_id": order["order_id"], "razorpay_payment_id": "pay_FORGED", "razorpay_signature": "0" * 64}
    assert client.post("/subscriptions/payments/verify", json={**access, **forged}).status_code == 409
    assert _webhook(client, "payment.captured", {"id": "pay_X", "order_id": order["order_id"], "amount": 7499900, "currency": "INR", "status": "captured"}).status_code == 400

    # ...then mock mode is switched off and real (fake-transport) Razorpay is configured.
    monkeypatch.delenv("MOCK_PAYMENTS_ENABLED")
    get_settings.cache_clear()
    fake = FakeRazorpay()
    monkeypatch.setattr(
        subscriptions,
        "get_provider",
        lambda: RazorpayProvider(key_id=KEY_ID, key_secret=KEY_SECRET, webhook_secret=WEBHOOK_SECRET, api_base="https://api.razorpay.test", transport=httpx.MockTransport(fake.handler)),
    )
    assert _simulate(client, access, order["order_id"], "success").status_code == 404  # simulator gone
    fake.orders[order["order_id"]] = {"id": order["order_id"], "amount": 7499900, "currency": "INR"}
    paid = fake.pay(order["order_id"])  # a correctly signed Razorpay result for the simulated order id
    refused = client.post("/subscriptions/payments/verify", json={**access, **paid})
    assert refused.status_code == 409 and "simulator" in refused.json()["detail"]
    hook = _webhook(client, "payment.captured", fake.payments[paid["razorpay_payment_id"]], event_id="evt_mock_1")
    assert hook.status_code == 200 and hook.json()["outcome"] == "unknown_order"
    db.expire_all()
    assert db.scalar(select(Payment.status).where(Payment.provider_order_id == order["order_id"])) == "created"
    real = _checkout(client, access)
    assert real["provider"] == "razorpay" and real["order_id"].startswith("order_T") and real["order_id"] != order["order_id"]
    assert db.scalar(select(Payment.environment).where(Payment.provider_order_id == real["order_id"])) == "development"


@pytest.mark.parametrize("environment", ["production", "staging", None, ""])
def test_database_refuses_a_mock_payment_outside_development(client, db, plans, emails, mock_mode, environment) -> None:
    access = _access(_register(client).json())
    registration = db.get(UniversityRegistrationRequest, access["reference"])
    db.add(Payment(registration_id=registration.id, provider="mock", environment=environment, provider_order_id="mock_order_prod", amount_minor=1, currency="INR", status="created"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_admin_payment_list_labels_simulated_payments(client, db, plans, emails, mock_mode) -> None:
    from app.bootstrap_platform_admin import create_first_platform_admin
    from factories import DEFAULT_PASSWORD

    create_first_platform_admin(db, "root@example.com", DEFAULT_PASSWORD)
    token = client.post("/auth/login", json={"email": "root@example.com", "password": DEFAULT_PASSWORD}).json()["access_token"]
    access = _access(_register(client).json())
    order = _checkout(client, access)
    _simulate(client, access, order["order_id"], "success")
    listed = client.get("/platform-admin/payments", headers={"Authorization": f"Bearer {token}"}).json()
    row = next(item for item in listed if item["order_reference"] == order["order_id"])
    assert row["is_mock"] is True and row["provider"] == "mock" and row["environment"] == "development"
    assert row["label"] == "TEST / MOCK PAYMENT" and row["status"] == "paid" and row["verified_via"] == "mock"
