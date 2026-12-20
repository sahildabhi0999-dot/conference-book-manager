"""Annual subscription registration, Razorpay verification and activation.

The gateway is a fake Razorpay server (httpx.MockTransport) that answers the same REST calls as
Razorpay; signatures are computed with test secrets exactly as Razorpay documents them. No real
gateway is contacted and no payment is assumed to succeed unless the fake gateway says so.
"""

import hashlib
import hmac
import json
import re
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import select

from app import subscriptions
from app.config import get_settings
from app.models import (
    Membership,
    PasswordResetToken,
    Payment,
    PaymentEvent,
    Subscription,
    SubscriptionPlan,
    University,
    UniversityRegistrationRequest,
    User,
)
from app.payments import RazorpayProvider
from app.university_registration import reset_rate_limiter

KEY_ID, KEY_SECRET, WEBHOOK_SECRET = "rzp_test_fakekey123", "test-key-secret", "test-webhook-secret"


class FakeRazorpay:
    """Just enough of Razorpay's Orders and Payments API for these tests."""

    def __init__(self) -> None:
        self.orders: dict[str, dict] = {}
        self.payments: dict[str, dict] = {}
        self.counter = 0
        self.down = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("gateway down")
        assert request.headers["authorization"].startswith("Basic ")
        if request.method == "POST" and request.url.path == "/v1/orders":
            body = json.loads(request.content)
            self.counter += 1
            order = {"id": f"order_T{self.counter:05d}", "entity": "order", "amount": body["amount"], "currency": body["currency"], "status": "created"}
            self.orders[order["id"]] = order
            return httpx.Response(200, json=order)
        match = re.fullmatch(r"/v1/payments/(pay_\w+)", request.url.path)
        if request.method == "GET" and match:
            payment = self.payments.get(match.group(1))
            return httpx.Response(200, json=payment) if payment else httpx.Response(400, json={"error": {"description": "The id provided does not exist"}})
        return httpx.Response(404, json={"error": {"description": "not found"}})

    def pay(self, order_id: str, *, status: str = "captured", amount: int | None = None, currency: str = "INR") -> dict:
        """Simulate the customer paying in Razorpay's checkout; returns what checkout gives the browser."""
        self.counter += 1
        payment_id = f"pay_T{self.counter:05d}"
        self.payments[payment_id] = {
            "id": payment_id,
            "entity": "payment",
            "order_id": order_id,
            "amount": self.orders[order_id]["amount"] if amount is None else amount,
            "currency": currency,
            "status": status,
            "error_description": "Card declined by bank" if status == "failed" else None,
        }
        signature = hmac.new(KEY_SECRET.encode(), f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
        return {"razorpay_order_id": order_id, "razorpay_payment_id": payment_id, "razorpay_signature": signature}


@pytest.fixture()
def gateway(monkeypatch):
    fake = FakeRazorpay()
    monkeypatch.setenv("RAZORPAY_KEY_ID", KEY_ID)
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", KEY_SECRET)
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", WEBHOOK_SECRET)
    get_settings.cache_clear()
    monkeypatch.setattr(
        subscriptions,
        "get_provider",
        lambda: RazorpayProvider(key_id=KEY_ID, key_secret=KEY_SECRET, webhook_secret=WEBHOOK_SECRET, api_base="https://api.razorpay.test", transport=httpx.MockTransport(fake.handler)),
    )
    reset_rate_limiter()
    yield fake
    get_settings.cache_clear()


@pytest.fixture()
def emails(monkeypatch):
    sent: list[tuple[str, str, str]] = []
    monkeypatch.setattr(subscriptions, "send_email", lambda to, subject, body: sent.append((to, subject, body)) or True)
    return sent


@pytest.fixture()
def plans(db):
    rows = [
        SubscriptionPlan(code="department", name="Department", summary="s", price_minor=2499900, currency="INR", duration_months=12, features=["a"], limits={"staff_seats": 5}, is_placeholder=True, sort_order=1),
        SubscriptionPlan(code="institution", name="Institution", summary="s", price_minor=7499900, currency="INR", duration_months=12, features=["b"], limits={}, is_placeholder=False, is_featured=True, sort_order=2),
        SubscriptionPlan(code="retired", name="Retired", summary="s", price_minor=100, currency="INR", duration_months=12, features=[], limits={}, is_active=False, sort_order=3),
    ]
    db.add_all(rows)
    db.commit()
    return {row.code: row for row in rows}


FORM = {
    "plan_code": "institution",
    "organization_type": "university",
    "organization_name": "Sunrise University",
    "contact_name": "Dr. Asha Rao",
    "designation": "Dean of Research",
    "official_email": "dean@sunrise.example.edu",
    "phone": "+91 98765 43210",
    "website": "www.sunrise.example.edu",
    "address": "12 College Road, Pune 411001",
}


def _register(client, **changes):
    return client.post("/subscriptions/registrations", json={**FORM, **changes})


def _access(created):
    return {"reference": created["reference"], "access_key": created["access_key"]}


def _checkout(client, access):
    response = client.post("/subscriptions/registrations/checkout", json=access)
    assert response.status_code == 200, response.text
    return response.json()


def _webhook(client, event_type, payment, event_id="evt_1", secret=WEBHOOK_SECRET):
    body = json.dumps({"entity": "event", "event": event_type, "payload": {"payment": {"entity": payment}}}).encode()
    signature = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return client.post(
        "/subscriptions/payments/razorpay/webhook",
        content=body,
        headers={"Content-Type": "application/json", "X-Razorpay-Signature": signature, "X-Razorpay-Event-Id": event_id},
    )


def test_public_plans_come_from_the_database(client, plans, gateway) -> None:
    data = client.get("/subscriptions/plans").json()
    assert [p["code"] for p in data["plans"]] == ["department", "institution"]  # inactive plan hidden
    assert data["plans"][0]["is_placeholder"] is True and data["plans"][1]["price_minor"] == 7499900
    assert data["payments_enabled"] is True and data["test_mode"] is True


def test_full_journey_register_pay_verify_activate_login(client, db, plans, gateway, emails) -> None:
    created = _register(client)
    assert created.status_code == 201, created.text
    access = _access(created.json())
    assert created.json()["status"]["state"] == "awaiting_payment"
    assert emails and "Continue your" in emails[-1][1] and created.json()["access_key"] in emails[-1][2]
    registration = db.get(UniversityRegistrationRequest, access["reference"])
    assert registration.flow == "subscription" and registration.password_hash is None and registration.website == "https://www.sunrise.example.edu"

    order = _checkout(client, access)
    assert order["amount_minor"] == 7499900 and order["currency"] == "INR" and order["key_id"] == KEY_ID
    paid = gateway.pay(order["order_id"])
    verified = client.post("/subscriptions/payments/verify", json={**access, **paid})
    assert verified.status_code == 200, verified.text
    body = verified.json()
    assert body["outcome"] == "activated" and body["status"]["state"] == "activated"
    assert body["status"]["payment"]["transaction_reference"] == paid["razorpay_payment_id"]
    assert re.fullmatch(r"CBM-\d\d-[2-9A-HJ-NP-Z]{6}", body["status"]["organization_code"])
    assert body["status"]["activation_email_status"] == "pending"  # the email is sent after the response
    assert client.post("/subscriptions/registrations/status", json=access).json()["activation_email_status"] == "sent"

    db.expire_all()
    university = db.scalar(select(University).where(University.organization_code == body["status"]["organization_code"]))
    assert university.organization_type == "university" and university.name == "Sunrise University"
    subscription = db.scalar(select(Subscription).where(Subscription.university_id == university.id))
    assert subscription.status == "active" and (subscription.ends_at - subscription.starts_at).days in (365, 366)
    owner = db.scalar(select(User).where(User.email == "dean@sunrise.example.edu"))
    assert db.scalar(select(Membership.role).where(Membership.user_id == owner.id)) == "owner"

    activation = [mail for mail in emails if "set your password" in mail[1]]
    assert len(activation) == 1 and "password" not in activation[0][2].split("link:")[0].lower().replace("set your password", "")
    token = parse_qs(urlparse(re.search(r"https?://\S+/activate\?\S+", activation[0][2]).group(0)).query)["token"][0]
    # No password works before activation; the activation link (reset endpoint) sets one.
    assert client.post("/auth/login", json={"email": "dean@sunrise.example.edu", "password": "anything-goes-123"}).status_code == 401
    assert client.post("/auth/reset-password", json={"token": token, "password": "Sunrise-Dean-Password-1"}).status_code == 200
    login = client.post("/auth/login", json={"email": "dean@sunrise.example.edu", "password": "Sunrise-Dean-Password-1"})
    assert login.status_code == 200
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {login.json()['access_token']}"}).json()
    assert me["role"] == "owner" and me["university_id"] == university.id
    assert client.post("/auth/reset-password", json={"token": token, "password": "Another-Password-123"}).status_code == 400  # single use


def test_webhook_activates_and_duplicate_webhooks_and_verify_are_idempotent(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    paid = gateway.pay(order["order_id"])
    entity = gateway.payments[paid["razorpay_payment_id"]]
    first = _webhook(client, "payment.captured", entity, event_id="evt_A")
    assert first.json() == {"status": "ok", "outcome": "activated"}
    again = _webhook(client, "payment.captured", entity, event_id="evt_A")
    assert again.json() == {"status": "duplicate"}
    other = _webhook(client, "order.paid", entity, event_id="evt_B")  # second event for the same payment
    assert other.json()["outcome"] == "already_paid"
    browser = client.post("/subscriptions/payments/verify", json={**access, **paid})
    assert browser.json()["outcome"] == "already_paid"
    assert db.scalar(select(University).where(University.name == "Sunrise University")) is not None
    assert len(db.scalars(select(University).where(University.name == "Sunrise University")).all()) == 1
    assert len(db.scalars(select(Subscription)).all()) == 1
    assert len([m for m in emails if "set your password" in m[1]]) == 1
    assert {e.event_id for e in db.scalars(select(PaymentEvent))} == {"evt_A", "evt_B"}


def test_forged_signatures_are_rejected(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    paid = gateway.pay(order["order_id"])
    forged = client.post("/subscriptions/payments/verify", json={**access, **paid, "razorpay_signature": "0" * 64})
    assert forged.status_code == 400
    entity = gateway.payments[paid["razorpay_payment_id"]]
    assert _webhook(client, "payment.captured", entity, secret="wrong-secret").status_code == 400
    unsigned = client.post("/subscriptions/payments/razorpay/webhook", json={"event": "payment.captured"})
    assert unsigned.status_code == 400
    # A signature made for another order cannot be replayed against this registration's order.
    other = _access(_register(client, official_email="other@sunrise.example.edu").json())
    other_order = _checkout(client, other)
    replay = client.post("/subscriptions/payments/verify", json={**other, **paid, "razorpay_order_id": other_order["order_id"]})
    assert replay.status_code == 400
    assert db.scalar(select(University).where(University.name == "Sunrise University")) is None
    assert client.post("/subscriptions/registrations/status", json=access).json()["state"] == "awaiting_payment"


def test_a_frontend_success_claim_without_a_captured_payment_activates_nothing(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    authorized = gateway.pay(order["order_id"], status="authorized")  # money not captured yet
    result = client.post("/subscriptions/payments/verify", json={**access, **authorized}).json()
    assert result["outcome"] == "pending" and result["status"]["state"] == "awaiting_payment"
    gateway.down = True  # gateway unreachable: the page keeps waiting, nothing is activated
    captured = gateway.pay(order["order_id"])
    pending = client.post("/subscriptions/payments/verify", json={**access, **captured}).json()
    assert pending["outcome"] == "pending"
    assert db.scalar(select(University).where(University.name == "Sunrise University")) is None
    gateway.down = False
    entity = gateway.payments[captured["razorpay_payment_id"]]
    assert _webhook(client, "payment.captured", entity, event_id="evt_late").json()["outcome"] == "activated"


def test_failed_payment_then_retry_succeeds_without_duplicates(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    failed = gateway.pay(order["order_id"], status="failed")
    outcome = _webhook(client, "payment.failed", gateway.payments[failed["razorpay_payment_id"]], event_id="evt_f").json()["outcome"]
    assert outcome == "failed"
    state = client.post("/subscriptions/registrations/status", json=access).json()
    assert state["state"] == "payment_failed" and "declined" in state["payment"]["failure_reason"]
    retry = _checkout(client, access)  # same order is reused, no new registration
    assert retry["order_id"] == order["order_id"]
    ok = gateway.pay(retry["order_id"])
    assert client.post("/subscriptions/payments/verify", json={**access, **ok}).json()["outcome"] == "activated"
    assert len(db.scalars(select(UniversityRegistrationRequest)).all()) == 1
    assert len(db.scalars(select(Payment)).all()) == 1


def test_wrong_amount_or_currency_never_activates(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    cheap = gateway.pay(order["order_id"], amount=100)
    result = client.post("/subscriptions/payments/verify", json={**access, **cheap}).json()
    assert result["outcome"] == "amount_mismatch" and result["status"]["state"] == "payment_issue"
    assert db.scalar(select(University).where(University.name == "Sunrise University")) is None
    assert client.post("/subscriptions/registrations/checkout", json=access).status_code == 409  # needs a person
    other = _access(_register(client, official_email="usd@sunrise.example.edu").json())
    usd = gateway.pay(_checkout(client, other)["order_id"], currency="USD")
    assert client.post("/subscriptions/payments/verify", json={**other, **usd}).json()["outcome"] == "amount_mismatch"


def test_a_second_payment_after_activation_is_flagged_for_refund(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    order = _checkout(client, access)
    first = gateway.pay(order["order_id"])
    assert client.post("/subscriptions/payments/verify", json={**access, **first}).json()["outcome"] == "activated"
    # A second order paid in another tab before the page updated.
    db.add(Payment(registration_id=access["reference"], provider="razorpay", provider_order_id="order_X", amount_minor=7499900, currency="INR", status="created"))
    db.commit()
    gateway.orders["order_X"] = {"id": "order_X", "amount": 7499900, "currency": "INR"}
    second = gateway.pay("order_X")
    outcome = _webhook(client, "payment.captured", gateway.payments[second["razorpay_payment_id"]], event_id="evt_2nd").json()["outcome"]
    assert outcome == "needs_refund"
    assert len(db.scalars(select(Subscription)).all()) == 1


def test_duplicate_registration_and_existing_accounts(client, db, plans, gateway, emails) -> None:
    first = _register(client)
    assert first.status_code == 201
    again = _register(client, organization_name="Sunrise University (again)")
    assert again.status_code == 409 and "already waiting for payment" in again.json()["detail"]
    assert "Continue your" in emails[-1][1]  # the link goes to the official email, not to the requester
    assert len(db.scalars(select(UniversityRegistrationRequest)).all()) == 1
    # The old key was replaced: only the emailed link works now.
    assert client.post("/subscriptions/registrations/status", json=_access(first.json())).status_code == 404
    new_key = parse_qs(urlparse(re.search(r"https?://\S+", emails[-1][2]).group(0)).query)["key"][0]
    assert client.post("/subscriptions/registrations/status", json={"reference": first.json()["reference"], "access_key": new_key}).status_code == 200
    db.add(User(email="taken@sunrise.example.edu", password_hash="x"))
    db.commit()
    assert _register(client, official_email="Taken@sunrise.example.edu").status_code == 409


def test_validation_and_plan_rules(client, plans, gateway, emails) -> None:
    bad = _register(client, phone="abc", website="not a site", organization_type="company", plan_code="retired")
    assert bad.status_code == 422
    assert _register(client, plan_code="retired").status_code == 422
    organizer = _register(client, organization_type="independent_organizer", official_email="org@events.example.org", website="")
    assert organizer.status_code == 201
    # Sample (placeholder) prices are only payable with test keys.
    sample = _access(_register(client, plan_code="department", official_email="d@sunrise.example.edu").json())
    assert client.post("/subscriptions/registrations/checkout", json=sample).status_code == 200


def test_placeholder_prices_cannot_be_charged_with_live_keys(client, plans, monkeypatch, emails) -> None:
    fake = FakeRazorpay()
    monkeypatch.setattr(
        subscriptions,
        "get_provider",
        lambda: RazorpayProvider(key_id="rzp_live_abc", key_secret=KEY_SECRET, webhook_secret=WEBHOOK_SECRET, api_base="https://x", transport=httpx.MockTransport(fake.handler)),
    )
    reset_rate_limiter()
    sample = _access(_register(client, plan_code="department").json())
    blocked = client.post("/subscriptions/registrations/checkout", json=sample)
    assert blocked.status_code == 409 and "not been confirmed" in blocked.json()["detail"] and not fake.orders


def test_checkout_without_gateway_keys_keeps_the_registration(client, plans, emails, monkeypatch) -> None:
    monkeypatch.setenv("RAZORPAY_KEY_ID", "")
    get_settings.cache_clear()
    reset_rate_limiter()
    access = _access(_register(client).json())
    response = client.post("/subscriptions/registrations/checkout", json=access)
    assert response.status_code == 503 and "saved" in response.json()["detail"]
    assert client.get("/subscriptions/plans").json()["payments_enabled"] is False
    get_settings.cache_clear()


def test_expired_activation_link_and_resend(client, db, plans, gateway, emails) -> None:
    access = _access(_register(client).json())
    paid = gateway.pay(_checkout(client, access)["order_id"])
    client.post("/subscriptions/payments/verify", json={**access, **paid})
    token = parse_qs(urlparse(re.search(r"https?://\S+/activate\?\S+", emails[-1][2]).group(0)).query)["token"][0]
    for record in db.scalars(select(PasswordResetToken)):
        record.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()
    assert client.post("/auth/reset-password", json={"token": token, "password": "Too-Late-Password-1"}).status_code == 400
    resent = client.post("/subscriptions/registrations/resend-activation", json=access)
    assert resent.status_code == 200
    assert client.post("/subscriptions/registrations/status", json=access).json()["activation_email_status"] == "sent"
    fresh = parse_qs(urlparse(re.search(r"https?://\S+/activate\?\S+", emails[-1][2]).group(0)).query)["token"][0]
    assert fresh != token
    assert client.post("/auth/reset-password", json={"token": fresh, "password": "In-Time-Password-12"}).status_code == 200
    for _ in range(2):
        client.post("/subscriptions/registrations/resend-activation", json=access)
    assert client.post("/subscriptions/registrations/resend-activation", json=access).status_code == 429


def test_email_not_configured_is_reported(client, db, plans, gateway, monkeypatch) -> None:
    monkeypatch.setattr(subscriptions, "send_email", lambda *args: False)  # SMTP_HOST empty
    access = _access(_register(client).json())
    paid = gateway.pay(_checkout(client, access)["order_id"])
    assert client.post("/subscriptions/payments/verify", json={**access, **paid}).json()["outcome"] == "activated"
    status_after = client.post("/subscriptions/registrations/status", json=access).json()
    assert status_after["state"] == "activated" and status_after["activation_email_status"] == "not_configured"


def test_wrong_access_keys_are_refused_and_rate_limited(client, plans, gateway, emails) -> None:
    reference = _register(client).json()["reference"]
    codes = [client.post("/subscriptions/registrations/status", json={"reference": reference, "access_key": f"wrong-key-{i:020d}"}).status_code for i in range(12)]
    assert codes[0] == 404 and codes[-1] == 429


def test_admin_can_set_real_prices_and_see_payments(client, db, plans, gateway, emails) -> None:
    from app.bootstrap_platform_admin import create_first_platform_admin
    from factories import DEFAULT_PASSWORD

    create_first_platform_admin(db, "root@example.com", DEFAULT_PASSWORD)
    token = client.post("/auth/login", json={"email": "root@example.com", "password": DEFAULT_PASSWORD}).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    plan = next(p for p in client.get("/platform-admin/subscription-plans", headers=headers).json() if p["code"] == "department")
    updated = client.patch(f"/platform-admin/subscription-plans/{plan['id']}", headers=headers, json={"price_minor": 3000000, "is_placeholder": False})
    assert updated.status_code == 200 and updated.json()["price_minor"] == 3000000 and updated.json()["is_placeholder"] is False
    access = _access(_register(client).json())
    _checkout(client, access)
    listed = client.get("/platform-admin/payments", headers=headers).json()
    assert listed[0]["organization_name"] == "Sunrise University" and listed[0]["status"] == "created"
    assert client.get("/platform-admin/payments", headers={"Authorization": "Bearer nope"}).status_code == 401
