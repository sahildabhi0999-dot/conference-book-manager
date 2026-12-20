"""Outgoing email: settings validation, verified TLS, headers, retries, logging and the test command.

A recording stand-in replaces smtplib's client classes, so these tests check exactly what the mailer
asks of the SMTP server. Real-server checks (Mailpit with STARTTLS, implicit TLS and an untrusted
certificate) are described in docs/EMAIL.md.
"""

import logging
import smtplib
import ssl

import pytest
from pydantic import ValidationError

from app import mailer, send_test_email
from app.config import Settings, get_settings, smtp_security

PASSWORD = "app-password-for-tests-only"


class FakeSMTP:
    """Records one SMTP session. Class attributes script failures for the next sessions."""

    sessions: list["FakeSMTP"] = []
    failures: list[BaseException | None] = []
    supports_starttls = True

    def __init__(self, host, port, timeout=None, context=None):
        self.host, self.port, self.timeout, self.context = host, port, timeout, context
        self.implicit_tls = False
        self.calls: list[str] = []
        self.starttls_context = None
        self.sent = []
        FakeSMTP.sessions.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.calls.append("quit")
        return False

    def ehlo(self):
        self.calls.append("ehlo")

    def starttls(self, context=None):
        if not FakeSMTP.supports_starttls:
            raise smtplib.SMTPNotSupportedError("STARTTLS extension not supported by server.")
        self.calls.append("starttls")
        self.starttls_context = context

    def login(self, username, password):
        self.calls.append(f"login:{username}")
        assert password == PASSWORD

    def send_message(self, message):
        failure = FakeSMTP.failures.pop(0) if FakeSMTP.failures else None
        if failure is not None:
            raise failure
        self.calls.append("send")
        self.sent.append(message)


class FakeSMTPSSL(FakeSMTP):
    def __init__(self, host, port, timeout=None, context=None):
        super().__init__(host, port, timeout, context)
        self.implicit_tls = True


@pytest.fixture()
def smtp(monkeypatch):
    FakeSMTP.sessions, FakeSMTP.failures, FakeSMTP.supports_starttls = [], [], True
    monkeypatch.setattr(mailer.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(mailer.smtplib, "SMTP_SSL", FakeSMTPSSL)
    monkeypatch.setattr(mailer, "RETRY_DELAY_SECONDS", 0)
    return FakeSMTP


def configure(monkeypatch, **values):
    base = {
        "SMTP_HOST": "smtp.mail-provider.example",
        "SMTP_PORT": "587",
        "SMTP_USERNAME": "books@university.example",
        "SMTP_PASSWORD": PASSWORD,
        "SMTP_FROM": "ConferenceBookManager <books@university.example>",
        "SMTP_SECURITY": "auto",
        "SMTP_REPLY_TO": "",
        "SUPPORT_EMAIL": "",
    }
    for key, value in {**base, **values}.items():
        monkeypatch.setenv(key, value)
    get_settings.cache_clear()
    return get_settings()


def _verifies(context) -> bool:
    return isinstance(context, ssl.SSLContext) and context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


# --------------------------------------------------------------------------- settings


@pytest.mark.parametrize(
    ("security", "port", "use_tls", "expected"),
    [("auto", 587, True, "starttls"), ("auto", 465, True, "ssl"), ("auto", 25, False, "none"), ("ssl", 2465, True, "ssl"), ("starttls", 465, True, "starttls"), ("none", 1025, True, "none")],
)
def test_connection_security_is_resolved(security, port, use_tls, expected) -> None:
    settings = Settings(app_environment="development", smtp_host="mail.example", smtp_port=port, smtp_use_tls=use_tls, smtp_security=security)
    assert smtp_security(settings) == expected


def test_settings_refuse_a_password_over_an_unencrypted_connection() -> None:
    with pytest.raises(ValidationError, match="would be sent unencrypted"):
        Settings(app_environment="development", smtp_host="mailpit", smtp_security="none", smtp_username="u", smtp_password="p")
    with pytest.raises(ValidationError, match="would be sent unencrypted"):
        Settings(app_environment="development", smtp_host="mail.example", smtp_use_tls=False, smtp_username="u", smtp_password="p")


def test_production_refuses_unencrypted_smtp_to_another_machine() -> None:
    common = {"app_environment": "production", "jwt_secret": "x" * 48, "smtp_from": "Books <books@university.example>", "smtp_security": "none"}
    with pytest.raises(ValidationError, match="Unencrypted SMTP to another machine"):
        Settings(smtp_host="relay.university.example", **common)
    assert Settings(smtp_host="localhost", **common).smtp_host == "localhost"  # a relay on the same machine


def test_sender_address_is_checked() -> None:
    with pytest.raises(ValidationError, match="SMTP_FROM must contain an email address"):
        Settings(app_environment="development", smtp_host="mail.example", smtp_from="ConferenceBookManager")
    with pytest.raises(ValidationError, match="address at your own domain"):
        Settings(app_environment="production", jwt_secret="x" * 48, smtp_host="mail.example")  # default @localhost sender
    # Without SMTP_HOST nothing is sent, so nothing is checked (existing installations keep starting).
    assert Settings(app_environment="production", jwt_secret="x" * 48).smtp_host == ""


# --------------------------------------------------------------------------- connection


def test_starttls_verifies_the_certificate_before_signing_in(smtp, monkeypatch) -> None:
    configure(monkeypatch)
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is True
    (session,) = smtp.sessions
    assert (session.host, session.port, session.timeout, session.implicit_tls) == ("smtp.mail-provider.example", 587, 15, False)
    assert session.calls == ["ehlo", "starttls", "ehlo", "login:books@university.example", "send", "quit"]
    assert _verifies(session.starttls_context)  # smtplib's own default would not verify


def test_implicit_tls_on_port_465_verifies_the_certificate(smtp, monkeypatch) -> None:
    configure(monkeypatch, SMTP_PORT="465")
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is True
    (session,) = smtp.sessions
    assert session.implicit_tls and _verifies(session.context)
    assert "starttls" not in session.calls and "login:books@university.example" in session.calls


def test_no_fallback_to_plain_text_when_starttls_is_missing(smtp, monkeypatch, caplog) -> None:
    configure(monkeypatch)
    smtp.supports_starttls = False
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is False
    assert len(smtp.sessions) == 1  # not retried
    assert not [call for call in smtp.sessions[0].calls if call.startswith("login") or call == "send"]
    assert "does not offer STARTTLS" in caplog.text


def test_local_test_server_without_encryption_or_login(smtp, monkeypatch) -> None:
    configure(monkeypatch, SMTP_HOST="mailpit", SMTP_PORT="1025", SMTP_SECURITY="none", SMTP_USERNAME="", SMTP_PASSWORD="")
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is True
    assert smtp.sessions[0].calls == ["ehlo", "send", "quit"]


# --------------------------------------------------------------------------- message


def test_message_headers_for_an_automated_sender(smtp, monkeypatch) -> None:
    configure(monkeypatch, SUPPORT_EMAIL="help@university.example")
    mailer.send_email("dean@sunrise.example.edu", "Set your password", "Hello ₹ and ü")
    message = smtp.sessions[0].sent[0]
    assert message["From"] == "ConferenceBookManager <books@university.example>" and message["To"] == "dean@sunrise.example.edu"
    assert message["Subject"] == "Set your password" and message["Date"]
    assert message["Message-ID"].endswith("@university.example>")
    assert message["Reply-To"] == "help@university.example"  # falls back to SUPPORT_EMAIL
    assert message["Auto-Submitted"] == "auto-generated"
    assert message.get_content().strip() == "Hello ₹ and ü"
    configure(monkeypatch, SMTP_REPLY_TO="replies@university.example", SUPPORT_EMAIL="help@university.example")
    mailer.send_email("dean@sunrise.example.edu", "Again", "Body")
    assert smtp.sessions[1].sent[0]["Reply-To"] == "replies@university.example"


def test_a_line_break_in_a_header_is_refused(smtp, monkeypatch, caplog) -> None:
    configure(monkeypatch)
    assert mailer.send_email("dean@sunrise.example.edu", "Hello\r\nBcc: victim@example.org", "Body") is False
    assert not smtp.sessions and "could not be built" in caplog.text


# --------------------------------------------------------------------------- failures


def test_a_temporary_failure_is_retried_once(smtp, monkeypatch) -> None:
    configure(monkeypatch)
    smtp.failures = [smtplib.SMTPServerDisconnected("gone")]
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is True
    assert len(smtp.sessions) == 2 and smtp.sessions[1].sent


def test_temporary_failures_give_up_after_the_retry(smtp, monkeypatch) -> None:
    configure(monkeypatch)
    smtp.failures = [smtplib.SMTPResponseException(451, b"try later"), smtplib.SMTPResponseException(451, b"try later")]
    assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is False
    assert len(smtp.sessions) == mailer.ATTEMPTS


@pytest.mark.parametrize(
    ("failure", "reason"),
    [
        (smtplib.SMTPAuthenticationError(535, b"bad credentials"), "rejected the username or password"),
        (smtplib.SMTPRecipientsRefused({"x@example.org": (550, b"no such user")}), "refused the recipient (550)"),
        (smtplib.SMTPResponseException(554, b"rejected"), "answered 554"),
    ],
)
def test_permanent_failures_are_not_retried_and_never_log_the_password(smtp, monkeypatch, caplog, failure, reason) -> None:
    configure(monkeypatch, APP_ENVIRONMENT="production", JWT_SECRET="x" * 48)
    smtp.failures = [failure]
    with caplog.at_level(logging.INFO):
        assert mailer.send_email("dean@sunrise.example.edu", "Subject", "Body") is False
    assert len(smtp.sessions) == 1 and reason in caplog.text
    assert PASSWORD not in caplog.text
    assert "dean@sunrise.example.edu" not in caplog.text  # recipients are masked outside development


def test_an_untrusted_certificate_is_a_permanent_failure() -> None:
    error = ssl.SSLCertVerificationError(1, "certificate verify failed")
    error.verify_message = "self-signed certificate"
    failure = mailer._classify(error)
    assert not failure.temporary and "could not be verified (self-signed certificate)" in failure.reason
    assert mailer._classify(ConnectionRefusedError()).temporary


def test_without_smtp_host_development_logs_the_message(monkeypatch, caplog) -> None:
    monkeypatch.setenv("SMTP_HOST", "")
    get_settings.cache_clear()
    assert mailer.send_email("dean@sunrise.example.edu", "Set your password", "link: http://x/activate?token=t") is False
    assert "Email not sent (SMTP_HOST is not set)" in caplog.text and "activate?token=t" in caplog.text


# --------------------------------------------------------------------------- test command


def test_send_test_email_command_reports_each_step(smtp, monkeypatch, capsys) -> None:
    configure(monkeypatch)
    assert send_test_email.main(["dean@sunrise.example.edu"]) == 0
    out = capsys.readouterr().out
    for expected in ("security  starttls", "Starting TLS (STARTTLS) and verifying the server certificate", "Signing in as books@university.example", "OK: the mail server accepted the message"):
        assert expected in out
    assert PASSWORD not in out and "(password set)" in out
    assert smtp.sessions[0].sent[0]["Subject"] == "ConferenceBookManager test email"


def test_send_test_email_command_failures(smtp, monkeypatch, capsys) -> None:
    configure(monkeypatch)
    smtp.failures = [smtplib.SMTPAuthenticationError(535, b"bad credentials")]
    assert send_test_email.main(["dean@sunrise.example.edu"]) == 1
    assert "FAILED: the mail server rejected the username or password (535)" in capsys.readouterr().out
    assert send_test_email.main(["not-an-address"]) == 2
    assert send_test_email.main([]) == 2
    monkeypatch.setenv("SMTP_HOST", "")
    get_settings.cache_clear()
    assert send_test_email.main(["dean@sunrise.example.edu"]) == 1
    assert "SMTP_HOST is not set" in capsys.readouterr().out
