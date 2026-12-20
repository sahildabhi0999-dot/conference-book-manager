"""Send one test email with the current SMTP settings and report each step.

    python -m app.send_test_email you@example.org
    docker compose exec api python -m app.send_test_email you@example.org

Exit code 0 when the mail server accepted the message, 1 otherwise. The password is never printed.
Delivery to the inbox can still fail later (spam filters, SPF/DKIM/DMARC): see docs/EMAIL.md.
"""

from __future__ import annotations

import sys
from datetime import UTC, datetime

from pydantic import EmailStr, TypeAdapter, ValidationError

from app.config import get_settings, smtp_security
from app.mailer import EmailFailure, build_message, deliver


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("Usage: python -m app.send_test_email you@example.org")
        return 2
    try:
        to = str(TypeAdapter(EmailStr).validate_python(argv[0].strip()))
    except ValidationError:
        print(f"Not an email address: {argv[0]!r}")
        return 2
    settings = get_settings()
    if not settings.smtp_host.strip():
        print("SMTP_HOST is not set, so the application sends no email. See docs/EMAIL.md.")
        return 1
    print("SMTP settings in use:")
    print(f"  host      {settings.smtp_host}:{settings.smtp_port}")
    print(f"  security  {smtp_security(settings)} (SMTP_SECURITY={settings.smtp_security})")
    print(f"  sign-in   {'as ' + settings.smtp_username if settings.smtp_username else 'none'}{' (password set)' if settings.smtp_password else ''}")
    print(f"  from      {settings.smtp_from}")
    reply_to = settings.smtp_reply_to.strip() or settings.support_email.strip()
    print(f"  reply-to  {reply_to or '(none)'}")
    message = build_message(
        settings,
        to,
        "ConferenceBookManager test email",
        "This is a test email from ConferenceBookManager.\n\n"
        f"Sent {datetime.now(UTC):%Y-%m-%d %H:%M UTC} by the {settings.app_environment} environment through "
        f"{settings.smtp_host}:{settings.smtp_port}.\n\n"
        "If you can read this, password reset, staff invitation and account activation emails will be delivered the same way.",
    )
    print(f"Sending a test email to {to}:")
    try:
        deliver(settings, message, on_step=lambda text: print(f"  - {text}"))
    except EmailFailure as failure:
        print(f"FAILED: {failure.reason}.")
        return 1
    print(f"OK: the mail server accepted the message ({message['Message-ID']}). Check the inbox, and the spam folder.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
