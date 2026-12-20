"""DEVELOPMENT-ONLY payment simulator ("TEST / MOCK PAYMENT").

Lets developers walk through the whole subscription journey (plan, registration, checkout,
success / failure / cancel, activation) without a Razorpay account. It is not a gateway and is never
presented as one:

* It runs only when MOCK_PAYMENTS_ENABLED=true AND APP_ENVIRONMENT is development or test. Settings
  refuse to load otherwise, the simulator routes are not registered outside those environments, every
  simulator request checks again, and this class refuses to be created otherwise.
* Records it creates carry provider='mock', ids that start with mock_order_ / mock_pay_, and the
  environment they were created in. No keys or credentials of any kind are used.
* It cannot confirm a payment through Razorpay's paths: checkout signatures never verify, there is no
  payment API to fetch from, and gateway webhooks are rejected. A simulated outcome is applied only by
  the simulator endpoint (app/mock_payments.py), through the same settle() as real payments.
"""

from __future__ import annotations

import secrets

from app.payments.base import GatewayError, GatewayOrder, GatewayPayment, PaymentProvider, WebhookEvent

MOCK_PROVIDER = "mock"
MOCK_LABEL = "TEST / MOCK PAYMENT"


def new_mock_payment_id() -> str:
    return f"mock_pay_{secrets.token_hex(10)}"


class MockPaymentProvider(PaymentProvider):
    name = MOCK_PROVIDER
    public_key = ""  # no key: the browser shows the on-page simulator instead of Razorpay Checkout
    is_test_mode = True

    def __init__(self) -> None:
        from app.config import get_settings, mock_payments_active

        if not mock_payments_active(get_settings()):
            raise RuntimeError("The mock payment simulator runs only with MOCK_PAYMENTS_ENABLED=true in development or test.")

    def create_order(self, *, amount_minor: int, currency: str, receipt: str, notes: dict[str, str]) -> GatewayOrder:
        return GatewayOrder(order_id=f"mock_order_{secrets.token_hex(10)}", amount_minor=amount_minor, currency=currency.upper())

    def verify_checkout_signature(self, *, order_id: str, payment_id: str, signature: str) -> bool:
        return False  # simulated payments are confirmed only by the simulator endpoint

    def fetch_payment(self, payment_id: str) -> GatewayPayment:
        raise GatewayError("TEST / MOCK payments are not fetched from a payment gateway.")

    def parse_webhook(self, *, body: bytes, signature: str | None, event_id: str | None) -> WebhookEvent:
        raise ValueError("mock payment mode does not accept gateway webhooks")
