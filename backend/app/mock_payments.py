"""DEVELOPMENT-ONLY payment simulator endpoints ("TEST / MOCK PAYMENT").

POST /subscriptions/mock-payments/simulate   {reference, access_key, order_id, outcome}
     outcome = "success" | "failure" | "cancel"

Three locks keep this out of production:
1. Settings refuse to load when MOCK_PAYMENTS_ENABLED=true and APP_ENVIRONMENT is not development or
   test (app/config.py), so such an API never starts.
2. app/main.py registers this router only when APP_ENVIRONMENT is development or test. In production
   the path does not exist at all.
3. Every request checks again (require_mock_mode) and answers 404 unless mock payments are active.

A simulated success is applied through subscriptions.settle(), the same code that applies a verified
Razorpay payment, so registration, activation and subscription rules are not duplicated. The simulator
acts only on payments with provider='mock' that belong to the registration whose private access key is
supplied; it can never settle a Razorpay payment.
"""

from __future__ import annotations

import secrets
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import Field
from sqlalchemy import select

from app.config import get_settings, mock_payments_active
from app.dependencies import DbSession
from app.models import Payment, PaymentEvent, RegistrationStatus
from app.observability import logger
from app.payments import MOCK_LABEL, MOCK_PROVIDER, GatewayPayment
from app.payments.mock import new_mock_payment_id
from app.subscriptions import AccessIn, _registration, settle, status_dict


def require_mock_mode() -> None:
    """Hide the simulator (404, like any unknown path) unless mock payments are active right now."""
    if not mock_payments_active(get_settings()):
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/subscriptions/mock-payments", tags=["development: mock payments"], dependencies=[Depends(require_mock_mode)])

FAILURE_REASON = f"Simulated failure ({MOCK_LABEL}): declined on purpose by the development payment simulator. No money was involved."


class SimulateIn(AccessIn):
    order_id: str = Field(min_length=1, max_length=100)
    outcome: Literal["success", "failure", "cancel"]


@router.post("/simulate")
def simulate(payload: SimulateIn, request: Request, background: BackgroundTasks, db: DbSession) -> dict:
    registration = _registration(db, payload, request)
    payment = db.scalar(select(Payment).where(Payment.provider_order_id == payload.order_id, Payment.registration_id == registration.id))
    if payment is None:
        raise HTTPException(status_code=404, detail="This payment does not belong to the registration.")
    if payment.provider != MOCK_PROVIDER:
        raise HTTPException(status_code=409, detail=f"Only {MOCK_LABEL}s can be simulated. This payment belongs to {payment.provider}.")
    if registration.status == RegistrationStatus.APPROVED.value or payment.status == "paid":
        raise HTTPException(status_code=409, detail="This registration is already paid and active.")
    if payment.status in ("amount_mismatch", "needs_refund"):
        raise HTTPException(status_code=409, detail="This payment needs to be checked by our team.")

    if payload.outcome == "cancel":
        # Like closing Razorpay's window: nothing reaches the server's payment state.
        outcome, event_type = "cancelled", "mock.checkout.cancelled"
    else:
        captured = payload.outcome == "success"
        gateway = GatewayPayment(
            payment_id=new_mock_payment_id(),
            order_id=payment.provider_order_id,
            amount_minor=payment.amount_minor,
            currency=payment.currency,
            status="captured" if captured else "failed",
            error_description=None if captured else FAILURE_REASON,
        )
        outcome = settle(db, payment, gateway, via="mock", background=background)
        event_type = "mock.payment.captured" if captured else "mock.payment.failed"
    db.add(PaymentEvent(provider=MOCK_PROVIDER, event_id=f"mock_evt_{secrets.token_hex(10)}", event_type=event_type, payment_id=payment.id, outcome=outcome))
    db.commit()
    db.refresh(registration)
    logger.warning("TEST / MOCK payment simulated", extra={"registration": registration.id, "outcome": outcome})
    return {"outcome": outcome, "simulated": True, "label": MOCK_LABEL, "status": status_dict(db, registration)}
