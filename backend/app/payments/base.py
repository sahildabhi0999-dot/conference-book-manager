"""The contract every payment gateway adapter implements.

The application never treats a browser redirect or callback as proof of payment. It only acts on:
  * a checkout signature it verified itself AND the payment fetched from the gateway's API, or
  * a webhook whose signature it verified,
and in both cases it compares the gateway's amount, currency and order with what it stored.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass


class PaymentsNotConfigured(Exception):
    """No gateway credentials are configured."""


class GatewayError(Exception):
    """The gateway could not be reached or refused a request. The message is safe to show."""


@dataclass(frozen=True)
class GatewayOrder:
    order_id: str
    amount_minor: int
    currency: str


@dataclass(frozen=True)
class GatewayPayment:
    payment_id: str
    order_id: str | None
    amount_minor: int
    currency: str
    # Normalised: 'captured' (money received), 'authorized' (not yet captured), 'failed', or other.
    status: str
    error_description: str | None = None


@dataclass(frozen=True)
class WebhookEvent:
    event_id: str
    event_type: str
    payment: GatewayPayment | None


class PaymentProvider(ABC):
    name: str
    public_key: str  # safe to send to the browser (checkout widget)
    is_test_mode: bool

    @abstractmethod
    def create_order(self, *, amount_minor: int, currency: str, receipt: str, notes: dict[str, str]) -> GatewayOrder: ...

    @abstractmethod
    def verify_checkout_signature(self, *, order_id: str, payment_id: str, signature: str) -> bool: ...

    @abstractmethod
    def fetch_payment(self, payment_id: str) -> GatewayPayment: ...

    @abstractmethod
    def parse_webhook(self, *, body: bytes, signature: str | None, event_id: str | None) -> WebhookEvent:
        """Verify the webhook signature and return the event. Raises ValueError when it is not authentic."""
