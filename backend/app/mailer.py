"""Outgoing email over SMTP. Configuration: SMTP_* settings, explained in docs/EMAIL.md.

Without SMTP_HOST nothing is sent. In development the message (which may hold a one-time link) is
written to the log instead, so the flows can still be followed locally.

Security
* The mail server's TLS certificate is always verified against the system's trusted authorities
  (SSL_CERT_FILE adds a private one). Python's smtplib does NOT verify by default, so the verifying
  context is passed explicitly for both STARTTLS and implicit TLS. There is no fallback to plain text.
* The SMTP password is only ever sent over an encrypted connection (settings refuse anything else) and
  never appears in logs. Recipient addresses are masked in logs outside development.

Callers use send_email(to, subject, body) and get True when a server accepted the message.
"""

from __future__ import annotations

import logging
import smtplib
import ssl
import time
from collections.abc import Callable
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

from app.config import Settings, get_settings, smtp_security
from app.observability import mask_email

logger = logging.getLogger(__name__)

ATTEMPTS = 2  # one retry, for temporary problems only
RETRY_DELAY_SECONDS = 2.0


class EmailFailure(Exception):
    """Delivery failed. ``reason`` is safe to log and show to an operator; ``temporary`` allows a retry."""

    def __init__(self, reason: str, *, temporary: bool) -> None:
        super().__init__(reason)
        self.reason = reason
        self.temporary = temporary


def build_message(settings: Settings, to: str, subject: str, body: str) -> EmailMessage:
    """A plain-text message with the headers mail providers expect from an automated sender."""
    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = to
    message["Subject"] = subject
    message["Date"] = formatdate(usegmt=True)
    sender_domain = parseaddr(settings.smtp_from)[1].rpartition("@")[2] or "localhost"
    message["Message-ID"] = make_msgid(domain=sender_domain)
    reply_to = settings.smtp_reply_to.strip() or settings.support_email.strip()
    if reply_to:
        message["Reply-To"] = reply_to
    # RFC 3834: tells mail servers and out-of-office rules not to auto-reply to these messages.
    message["Auto-Submitted"] = "auto-generated"
    message.set_content(body)
    return message


def _classify(exc: BaseException) -> EmailFailure:
    if isinstance(exc, EmailFailure):
        return exc
    if isinstance(exc, ssl.SSLCertVerificationError):
        return EmailFailure(f"the mail server's TLS certificate could not be verified ({exc.verify_message})", temporary=False)
    if isinstance(exc, ssl.SSLError):
        return EmailFailure("the TLS connection to the mail server failed (check SMTP_SECURITY and SMTP_PORT)", temporary=False)
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        return EmailFailure(f"the mail server rejected the username or password ({exc.smtp_code})", temporary=False)
    if isinstance(exc, smtplib.SMTPNotSupportedError):
        return EmailFailure("the mail server does not offer STARTTLS or login on this port (check SMTP_SECURITY and SMTP_PORT)", temporary=False)
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        codes = sorted({code for code, _ in exc.recipients.values()})
        return EmailFailure(f"the mail server refused the recipient ({', '.join(map(str, codes))})", temporary=all(400 <= c < 500 for c in codes))
    if isinstance(exc, smtplib.SMTPServerDisconnected):
        return EmailFailure("the mail server closed the connection", temporary=True)
    if isinstance(exc, smtplib.SMTPResponseException):
        return EmailFailure(f"the mail server answered {exc.smtp_code}", temporary=400 <= exc.smtp_code < 500)
    if isinstance(exc, smtplib.SMTPException):
        return EmailFailure(f"SMTP error ({type(exc).__name__})", temporary=False)
    if isinstance(exc, (TimeoutError, ConnectionError, OSError)):
        return EmailFailure(f"the mail server could not be reached ({type(exc).__name__})", temporary=True)
    return EmailFailure(f"unexpected error ({type(exc).__name__})", temporary=False)


def deliver(settings: Settings, message: EmailMessage, on_step: Callable[[str], None] | None = None) -> None:
    """Hand one message to the SMTP server, or raise EmailFailure. ``on_step`` reports progress (test command)."""
    step = on_step or (lambda _text: None)
    security = smtp_security(settings)
    host, port, timeout = settings.smtp_host.strip(), settings.smtp_port, settings.smtp_timeout_seconds
    if security == "none" and (settings.smtp_username or settings.smtp_password):
        raise EmailFailure("refusing to send the SMTP password over an unencrypted connection", temporary=False)
    context = ssl.create_default_context()  # verifies the certificate and the host name
    try:
        if security == "ssl":
            step(f"Connecting to {host}:{port} with TLS")
            client: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=timeout, context=context)
        else:
            step(f"Connecting to {host}:{port}")
            client = smtplib.SMTP(host, port, timeout=timeout)
        with client:
            client.ehlo()
            if security == "starttls":
                step("Starting TLS (STARTTLS) and verifying the server certificate")
                client.starttls(context=context)
                client.ehlo()
            elif security == "ssl":
                step("TLS established and server certificate verified")
            else:
                step("No encryption (SMTP_SECURITY=none): local test servers only")
            if settings.smtp_username:
                step(f"Signing in as {settings.smtp_username}")
                client.login(settings.smtp_username, settings.smtp_password)
            step("Sending the message")
            client.send_message(message)
    except Exception as exc:  # noqa: BLE001 - every failure is classified, none may escape to the caller
        raise _classify(exc) from exc
    step("Accepted by the mail server")


def send_email(to: str, subject: str, body: str) -> bool:
    """Send a plain-text email. Returns whether an SMTP server accepted it. Never raises."""
    settings = get_settings()
    if not settings.smtp_host.strip():
        # No mail server configured. The body (which holds a one-time link) is logged only in development.
        if settings.app_environment == "development":
            logger.warning("Email not sent (SMTP_HOST is not set). To: %s | %s\n%s", to, subject, body)
        else:
            logger.error("Email to %s was not sent: SMTP_HOST is not configured.", mask_email(to))
        return False
    try:
        message = build_message(settings, to, subject, body)
    except (ValueError, TypeError) as exc:  # e.g. a line break in a header
        logger.error("Email to %s was not sent: the message could not be built (%s).", mask_email(to), type(exc).__name__)
        return False
    for attempt in range(1, ATTEMPTS + 1):
        try:
            deliver(settings, message)
        except EmailFailure as failure:
            if failure.temporary and attempt < ATTEMPTS:
                logger.warning("Email to %s failed (%s); retrying.", mask_email(to), failure.reason)
                time.sleep(RETRY_DELAY_SECONDS)
                continue
            logger.error("Email to %s could not be sent: %s.", mask_email(to), failure.reason)
            return False
        logger.info("Email to %s accepted by the mail server.", mask_email(to))
        return True
    return False
