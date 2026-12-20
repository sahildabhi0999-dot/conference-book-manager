from email.utils import parseaddr
from functools import lru_cache
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# The only environments in which the development payment simulator may run (see mock_payments_active).
MOCK_PAYMENT_ENVIRONMENTS = ("development", "test")


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://cbm_dev:cbm_dev_password_change_me@localhost:5432/conferencebookmanager"
    jwt_secret: str = "development-only-secret-change-before-use-123456"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    # Browser session cookies are Secure in production by default; override only for special setups.
    session_cookie_secure: bool | None = None
    frontend_origin: str = "http://localhost:3001"
    # More browser origins allowed to call the API, comma separated (for example "https://books.example.edu").
    frontend_origins: str = ""
    # Allow any localhost / private-network origin (see app/cors.py). Unset: on for local installs only.
    cors_allow_local_network: bool | None = None
    # Sign-in errors say whether the email or the password is wrong. false: one generic "Invalid email or password".
    login_separate_errors: bool = True
    app_environment: str = "production"
    public_registration_enabled: bool = False
    platform_admin_bootstrap_enabled: bool = False
    paper_storage_dir: str = "var/papers"
    paper_max_upload_bytes: int = Field(default=20 * 1024 * 1024, gt=0)
    header_logo_max_upload_bytes: int = Field(default=5 * 1024 * 1024, gt=0)
    # Book generation
    generate_max_posters: int = Field(default=500, ge=1)
    generate_max_papers: int = Field(default=300, ge=1)
    generated_keep_count: int = Field(default=10, ge=1)
    # PDFs are built in memory (roughly 4x the size of the images/papers in the book), so only this many
    # books are generated at the same time per API process; other requests get 503 + Retry-After.
    generate_max_concurrent: int = Field(default=1, ge=1)
    generate_wait_seconds: float = Field(default=5, ge=0)
    # Background generation jobs: one worker thread per API process (disable only for tests/tools).
    job_worker_enabled: bool = True
    # A running job with no heartbeat for this long is treated as interrupted (process died).
    job_stale_seconds: int = Field(default=120, ge=10)
    # Sign-in protection (counts failed attempts)
    login_max_failures: int = Field(default=5, ge=1)
    login_max_failures_per_ip: int = Field(default=30, ge=1)
    login_window_seconds: int = Field(default=15 * 60, gt=0)
    login_lockout_seconds: int = Field(default=15 * 60, gt=0)
    trust_proxy_headers: bool = False  # set true only behind a reverse proxy you control
    trusted_proxy_hops: int = Field(default=1, ge=1, le=10)  # proxies in front of the API; client = Nth entry from the right
    # Password reset
    password_reset_token_minutes: int = Field(default=30, gt=0)
    password_reset_max_requests: int = Field(default=5, ge=1)
    password_reset_window_seconds: int = Field(default=60 * 60, gt=0)
    # External conference source (read-only). Leave the URL empty to manage conferences by hand only.
    # The query is written by the operator against their own schema and must return the columns
    # external_id, title, year and university_key (aliases), plus optionally is_active; any other
    # columns are kept as source details. See docs/CONFERENCE_SOURCE.md.
    conference_source_url: str = ""
    conference_source_query: str = ""
    conference_source_system: str = Field(default="conference-db", min_length=1, max_length=100)
    # Optional JSON object mapping the source's university_key values to university slugs here.
    conference_source_university_map: str = ""
    conference_source_timeout_seconds: int = Field(default=30, ge=1, le=600)
    conference_source_max_rows: int = Field(default=20000, ge=1)
    # Monitoring. LOG_FORMAT: json (default in production) or text (default elsewhere).
    log_format: str = ""
    log_level: str = "INFO"
    # Optional webhook for operator alerts (Slack/Teams/Mattermost-style {"text": ...}).
    alert_webhook_url: str = ""
    alert_throttle_seconds: int = Field(default=900, ge=0)
    # Readiness fails when the file storage has less free space than this.
    min_free_disk_mb: int = Field(default=500, ge=0)
    # Subscriptions and payments (Razorpay). Leave the keys empty to keep checkout switched off.
    # Use rzp_test_ keys for testing; sample (placeholder) plan prices can only be charged with test keys.
    razorpay_key_id: str = ""
    razorpay_key_secret: str = ""
    razorpay_webhook_secret: str = ""
    razorpay_api_base: str = "https://api.razorpay.com"
    # DEVELOPMENT-ONLY payment simulator (TEST / MOCK payments, no gateway, no money). Allowed only when
    # APP_ENVIRONMENT is development or test: in any other environment the API refuses to start.
    mock_payments_enabled: bool = False
    # How long the "set your password" link in the activation email stays valid.
    activation_link_hours: int = Field(default=72, ge=1, le=720)
    # Shown on the public site's contact section when set.
    support_email: str = ""
    # Staff invitations
    invitation_days: int = Field(default=7, ge=1, le=60)
    # Outgoing email (leave smtp_host empty to disable). See docs/EMAIL.md.
    smtp_host: str = ""
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str = ""
    smtp_password: str = ""
    # Older switch, still honoured when SMTP_SECURITY is "auto": false means no encryption.
    smtp_use_tls: bool = True
    # auto (ssl on port 465, otherwise starttls) | starttls (usually 587) | ssl (implicit TLS, usually 465)
    # | none (unencrypted: local test servers only, never with a username and password).
    smtp_security: Literal["auto", "starttls", "ssl", "none"] = "auto"
    smtp_timeout_seconds: float = Field(default=15, gt=0, le=120)
    smtp_from: str = "ConferenceBookManager <no-reply@localhost>"
    # Where replies go; falls back to SUPPORT_EMAIL. Leave both empty for no Reply-To.
    smtp_reply_to: str = ""
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @model_validator(mode="after")
    def validate_production_security(self) -> "Settings":
        if self.app_environment.lower() == "production":
            normalized_secret = self.jwt_secret.strip().lower()
            if len(self.jwt_secret.strip()) < 32:
                raise ValueError("JWT_SECRET must contain at least 32 characters in production")
            if normalized_secret.startswith(("development-", "replace-with-", "change-me")):
                raise ValueError("JWT_SECRET must be replaced with a secure random value in production")
        return self

    @model_validator(mode="after")
    def validate_smtp(self) -> "Settings":
        if not self.smtp_host.strip():
            return self
        security = smtp_security(self)
        if security == "none" and (self.smtp_username or self.smtp_password):
            raise ValueError(
                "SMTP_USERNAME/SMTP_PASSWORD would be sent unencrypted. Use SMTP_SECURITY=starttls (usually port 587) "
                "or ssl (usually port 465)."
            )
        if (
            self.app_environment.strip().lower() == "production"
            and security == "none"
            and self.smtp_host.strip().lower() not in LOCAL_SMTP_HOSTS
        ):
            raise ValueError(
                "Unencrypted SMTP to another machine is refused in production: emails carry one-time sign-in links. "
                "Use SMTP_SECURITY=starttls or ssl."
            )
        sender = parseaddr(self.smtp_from)[1]
        if "@" not in sender:
            raise ValueError("SMTP_FROM must contain an email address, for example: ConferenceBookManager <no-reply@your-domain>")
        if self.app_environment.strip().lower() == "production" and sender.rsplit("@", 1)[1].lower() in ("localhost", "localhost.localdomain"):
            raise ValueError("Set SMTP_FROM to an address at your own domain; mail from @localhost is rejected by most providers.")
        return self

    @model_validator(mode="after")
    def refuse_mock_payments_outside_development(self) -> "Settings":
        if self.mock_payments_enabled and self.app_environment.strip().lower() not in MOCK_PAYMENT_ENVIRONMENTS:
            raise ValueError(
                "MOCK_PAYMENTS_ENABLED is for local development only. It is refused when APP_ENVIRONMENT is "
                f"{self.app_environment!r}; it is allowed only when APP_ENVIRONMENT is development or test."
            )
        return self


def smtp_security(settings: "Settings") -> str:
    """The connection security actually used: starttls, ssl or none."""
    if settings.smtp_security != "auto":
        return settings.smtp_security
    if settings.smtp_port == 465:
        return "ssl"
    return "starttls" if settings.smtp_use_tls else "none"


LOCAL_SMTP_HOSTS = ("localhost", "127.0.0.1", "::1")


def mock_payments_active(settings: "Settings") -> bool:
    """True only when the simulator is switched on AND the environment is development or test.

    Checked again on every simulator request, so even a settings object that skipped validation
    cannot open the simulator in production.
    """
    return bool(settings.mock_payments_enabled) and str(settings.app_environment).strip().lower() in MOCK_PAYMENT_ENVIRONMENTS


@lru_cache
def get_settings() -> Settings:
    return Settings()
