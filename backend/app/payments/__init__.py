"""Payment gateways behind one small interface (see base.py). Razorpay is the implemented provider.

mock.py is a DEVELOPMENT-ONLY simulator, used instead of Razorpay only when MOCK_PAYMENTS_ENABLED=true
and APP_ENVIRONMENT is development or test.
"""

from app.payments.base import GatewayError, GatewayOrder, GatewayPayment, PaymentProvider, PaymentsNotConfigured
from app.payments.mock import MOCK_LABEL, MOCK_PROVIDER, MockPaymentProvider
from app.payments.razorpay import RazorpayProvider


def get_provider() -> PaymentProvider:
    """The configured provider. Raises PaymentsNotConfigured when no gateway keys are set.

    The development simulator replaces Razorpay only when mock payments are active (development or
    test with MOCK_PAYMENTS_ENABLED=true); in every other case this is unchanged.
    """
    from app.config import get_settings, mock_payments_active

    settings = get_settings()
    if mock_payments_active(settings):
        return MockPaymentProvider()
    if not (settings.razorpay_key_id.strip() and settings.razorpay_key_secret.strip()):
        raise PaymentsNotConfigured("Online payment is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).")
    return RazorpayProvider(
        key_id=settings.razorpay_key_id.strip(),
        key_secret=settings.razorpay_key_secret.strip(),
        webhook_secret=settings.razorpay_webhook_secret.strip(),
        api_base=settings.razorpay_api_base,
    )


__all__ = [
    "GatewayError",
    "GatewayOrder",
    "GatewayPayment",
    "MOCK_LABEL",
    "MOCK_PROVIDER",
    "MockPaymentProvider",
    "PaymentProvider",
    "PaymentsNotConfigured",
    "RazorpayProvider",
    "get_provider",
]
