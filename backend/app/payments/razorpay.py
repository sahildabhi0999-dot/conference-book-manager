"""Razorpay adapter (Orders API + Standard Checkout + webhooks), using its REST API directly.

* Orders:        POST {api}/v1/orders                      (HTTP basic auth: key id / key secret)
* Payments:      GET  {api}/v1/payments/{payment_id}
* Checkout:      razorpay_signature = HMAC-SHA256(key_secret, "<stored order id>|<payment id>")
* Webhooks:      X-Razorpay-Signature = HMAC-SHA256(webhook_secret, raw request body);
                 x-razorpay-event-id is unique per event and is used to drop duplicate deliveries.

Amounts are integers in the currency's smallest unit (paise for INR).
"""

from __future__ import annotations

import hashlib
import hmac
import json

import httpx

from app.payments.base import GatewayError, GatewayOrder, GatewayPayment, PaymentProvider, WebhookEvent

TIMEOUT = httpx.Timeout(15.0, connect=5.0)


def _hmac_hex(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def _payment_from(entity: dict) -> GatewayPayment:
    return GatewayPayment(
        payment_id=str(entity.get("id", "")),
        order_id=entity.get("order_id"),
        amount_minor=int(entity.get("amount", -1)),
        currency=str(entity.get("currency", "")).upper(),
        status=str(entity.get("status", "")),
        error_description=entity.get("error_description"),
    )


class RazorpayProvider(PaymentProvider):
    name = "razorpay"

    def __init__(self, *, key_id: str, key_secret: str, webhook_secret: str, api_base: str, transport: httpx.BaseTransport | None = None) -> None:
        self.public_key = key_id
        self._secret = key_secret
        self._webhook_secret = webhook_secret
        self._api = api_base.rstrip("/")
        self._transport = transport
        self.is_test_mode = key_id.startswith("rzp_test_")

    def _client(self) -> httpx.Client:
        return httpx.Client(base_url=self._api, auth=(self.public_key, self._secret), timeout=TIMEOUT, transport=self._transport)

    def _call(self, method: str, path: str, **kwargs) -> dict:
        try:
            with self._client() as client:
                response = client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise GatewayError("The payment gateway could not be reached. Try again in a moment.") from exc
        if response.status_code == 401:
            raise GatewayError("The payment gateway rejected the server's credentials.")
        if response.status_code >= 400:
            try:
                description = response.json().get("error", {}).get("description")
            except ValueError:
                description = None
            raise GatewayError(f"The payment gateway refused the request{': ' + description if description else ''}.")
        return response.json()

    def create_order(self, *, amount_minor: int, currency: str, receipt: str, notes: dict[str, str]) -> GatewayOrder:
        data = self._call("POST", "/v1/orders", json={"amount": amount_minor, "currency": currency, "receipt": receipt[:40], "notes": notes})
        return GatewayOrder(order_id=str(data["id"]), amount_minor=int(data["amount"]), currency=str(data["currency"]).upper())

    def verify_checkout_signature(self, *, order_id: str, payment_id: str, signature: str) -> bool:
        expected = _hmac_hex(self._secret, f"{order_id}|{payment_id}".encode())
        return hmac.compare_digest(expected, (signature or "").strip())

    def fetch_payment(self, payment_id: str) -> GatewayPayment:
        return _payment_from(self._call("GET", f"/v1/payments/{payment_id}"))

    def parse_webhook(self, *, body: bytes, signature: str | None, event_id: str | None) -> WebhookEvent:
        if not self._webhook_secret:
            raise ValueError("RAZORPAY_WEBHOOK_SECRET is not configured")
        if not signature or not hmac.compare_digest(_hmac_hex(self._webhook_secret, body), signature.strip()):
            raise ValueError("invalid webhook signature")
        try:
            data = json.loads(body)
        except ValueError as exc:
            raise ValueError("webhook body is not JSON") from exc
        entity = ((data.get("payload") or {}).get("payment") or {}).get("entity")
        identifier = (event_id or "").strip()
        if not identifier:
            # Older deliveries without the header: derive a stable id from the event content.
            identifier = "sha256:" + hashlib.sha256(body).hexdigest()
        return WebhookEvent(event_id=identifier[:100], event_type=str(data.get("event", "")), payment=_payment_from(entity) if entity else None)
