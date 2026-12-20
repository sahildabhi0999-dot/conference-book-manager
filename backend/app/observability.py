"""Logging, request IDs, error tracking, health/readiness and alerts. No extra infrastructure.

Logs
  One JSON object per line in production (LOG_FORMAT=json), readable text in development.
  Every line written while handling a request carries its request_id; responses return it in
  X-Request-ID so a user's error report can be matched to the log. Access-log lines contain the
  method, path (no query string), status and duration only: no client IP, headers, cookies, bodies
  or user data. Fields whose names look sensitive (password, token, secret, cookie, authorization…)
  are replaced with "[redacted]".

Errors
  Unhandled exceptions are logged with their traceback, counted, and kept in a small in-memory list
  (time, request id, route, exception type; never the message, which may contain data). The user
  receives a generic 500 with the request id.

Health
  GET /health          liveness (no database), unchanged.
  GET /health/ready    readiness: database, migrations, file storage, job worker. Public, but it
                       only says which checks pass. 200 when ready, 503 otherwise.
  GET /platform-admin/monitoring  full details for platform admins (latency, queue, errors, sync).

Alerts
  If ALERT_WEBHOOK_URL is set, a JSON message ({"text": …}, Slack/Teams/Mattermost compatible) is
  posted when a server error happens, a generation job finally fails, or a conference sync fails.
  The same alert is sent at most once per ALERT_THROTTLE_SECONDS. deploy/monitor.sh checks
  readiness from cron for outages the app cannot report itself.
"""

from __future__ import annotations

import collections
import contextvars
import json
import logging
import re
import shutil
import sys
import threading
import time
import traceback
import urllib.request
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.config import get_settings

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)
logger = logging.getLogger("cbm")
access_logger = logging.getLogger("cbm.access")

_SENSITIVE = re.compile(r"pass|token|secret|cookie|authori|credential|session|csrf|jwt|smtp_|api_key|dsn", re.I)
_STANDARD_ATTRS = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {"message", "asctime", "taskName", "color_message"}
_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")

# Stamp the current request id on every log record when it is created, so it survives handlers
# that format records later (queues, test capture) after the request has finished.
_base_factory = logging.getLogRecordFactory()


def _record_factory(*args, **kwargs) -> logging.LogRecord:
    record = _base_factory(*args, **kwargs)
    if not hasattr(record, "request_id"):
        record.request_id = request_id_var.get()
    return record


if not getattr(_base_factory, "_cbm", False):
    _record_factory._cbm = True  # type: ignore[attr-defined]
    logging.setLogRecordFactory(_record_factory)


def mask_email(address: str | None) -> str:
    """'jane.doe@uni.edu' -> 'j***@uni.edu' (enough to tell messages apart, not to identify)."""
    if not address or "@" not in address:
        return "***"
    local, _, domain = address.partition("@")
    return f"{local[:1]}***@{domain}"


def _clean(key: str, value: Any) -> Any:
    if _SENSITIVE.search(key):
        return "[redacted]"
    if isinstance(value, dict):
        return {k: _clean(str(k), v) for k, v in value.items()}
    if isinstance(value, str | int | float | bool) or value is None:
        return value
    if isinstance(value, list | tuple):
        return [_clean(key, item) for item in value]
    return str(value)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
        }
        request_id = getattr(record, "request_id", None) or request_id_var.get()
        if request_id:
            entry["request_id"] = request_id
        for key, value in vars(record).items():
            if key not in _STANDARD_ATTRS and key != "request_id" and not key.startswith("_"):
                entry[key] = _clean(key, value)
        if record.exc_info:
            entry["exception"] = record.exc_info[0].__name__ if record.exc_info[0] else None
            entry["traceback"] = "".join(traceback.format_exception(*record.exc_info))[-8000:]
        return json.dumps(entry, default=str, ensure_ascii=False)


class TextFormatter(logging.Formatter):
    def __init__(self) -> None:
        super().__init__("%(asctime)s %(levelname)-7s %(name)s: %(message)s")

    def format(self, record: logging.LogRecord) -> str:
        line = super().format(record)
        request_id = getattr(record, "request_id", None) or request_id_var.get()
        return f"{line} [req {request_id}]" if request_id else line


def configure_logging() -> None:
    settings = get_settings()
    fmt = (settings.log_format or ("json" if settings.app_environment.lower() == "production" else "text")).lower()
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter() if fmt == "json" else TextFormatter())
    root = logging.getLogger()
    for existing in list(root.handlers):
        if getattr(existing, "_cbm", False):
            root.removeHandler(existing)
    handler._cbm = True  # type: ignore[attr-defined]
    root.addHandler(handler)
    root.setLevel(settings.log_level.upper())
    # uvicorn's own access log repeats ours (and includes client IPs and query strings).
    logging.getLogger("uvicorn.access").disabled = True
    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).handlers.clear()
        logging.getLogger(name).propagate = True


# ------------------------------------------------------------------------------ error tracking


class ErrorTracker:
    def __init__(self, keep: int = 50) -> None:
        self.recent: collections.deque[dict] = collections.deque(maxlen=keep)
        self.total = 0
        self.lock = threading.Lock()

    def record(self, *, kind: str, where: str, request_id: str | None = None) -> None:
        with self.lock:
            self.total += 1
            self.recent.appendleft({"at": datetime.now(UTC).isoformat(), "type": kind, "where": where, "request_id": request_id})

    def snapshot(self) -> dict:
        with self.lock:
            since = datetime.now(UTC) - timedelta(hours=1)
            last_hour = sum(1 for item in self.recent if datetime.fromisoformat(item["at"]) >= since)
            return {"total_since_start": self.total, "last_hour": last_hour, "recent": list(self.recent)[:20]}


errors = ErrorTracker()


# ------------------------------------------------------------------------------ alerts

_alert_last: dict[str, float] = {}
_alert_lock = threading.Lock()


def _post(url: str, payload: dict) -> None:
    try:
        request = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(request, timeout=10):
            pass
    except Exception as exc:  # alerts must never break the app
        logger.warning("alert could not be delivered", extra={"error_type": type(exc).__name__})


def alert(key: str, message: str) -> bool:
    """Send an operator alert (throttled per key). Returns whether one was sent."""
    settings = get_settings()
    url = settings.alert_webhook_url.strip()
    logger.warning("alert: %s", message, extra={"alert_key": key})
    if not url:
        return False
    now = time.monotonic()
    with _alert_lock:
        if now - _alert_last.get(key, -1e9) < settings.alert_throttle_seconds:
            return False
        _alert_last[key] = now
    text_message = f"[ConferenceBookManager {settings.app_environment}] {message}"
    threading.Thread(target=_post, args=(url, {"text": text_message}), daemon=True).start()
    return True


# ------------------------------------------------------------------------------ middleware


async def request_context(request: Request, call_next):
    incoming = request.headers.get("X-Request-ID", "")
    request_id = incoming if _REQUEST_ID.match(incoming) else uuid.uuid4().hex
    token = request_id_var.set(request_id)
    started = time.perf_counter()
    status_code = 500
    try:
        try:
            response = await call_next(request)
        except Exception as exc:
            route = request.scope.get("route")
            where = f"{request.method} {getattr(route, 'path', request.url.path)}"
            logger.exception("unhandled error", extra={"route": where})
            errors.record(kind=type(exc).__name__, where=where, request_id=request_id)
            alert(f"error:{where}:{type(exc).__name__}", f"Server error {type(exc).__name__} on {where} (request {request_id}).")
            response = JSONResponse(
                status_code=500,
                content={"detail": "The server could not complete this request. Try again later.", "request_id": request_id},
            )
        status_code = response.status_code
        response.headers["X-Request-ID"] = request_id
        return response
    finally:
        route = request.scope.get("route")
        access_logger.info(
            "request",
            extra={
                "method": request.method,
                "path": request.url.path,  # no query string
                "route": getattr(route, "path", None),
                "status": status_code,
                "duration_ms": round((time.perf_counter() - started) * 1000, 1),
            },
        )
        request_id_var.reset(token)


# ------------------------------------------------------------------------------ health checks


def _migration_heads() -> set[str]:
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    root = Path(__file__).resolve().parent.parent
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "alembic"))
    return set(ScriptDirectory.from_config(config).get_heads())


_HEADS: set[str] | None = None


def run_checks(db: Session) -> dict[str, dict]:
    global _HEADS
    from app.generation_jobs import worker_status

    settings = get_settings()
    checks: dict[str, dict] = {}
    started = time.perf_counter()
    try:
        db.execute(text("SELECT 1"))
        checks["database"] = {"ok": True, "latency_ms": round((time.perf_counter() - started) * 1000, 1)}
    except Exception as exc:
        db.rollback()
        checks["database"] = {"ok": False, "error": type(exc).__name__}
        return checks  # nothing else can be checked without the database
    try:
        if _HEADS is None:
            _HEADS = _migration_heads()
        current = set(db.scalars(text("SELECT version_num FROM alembic_version")))
        checks["migrations"] = {"ok": current == _HEADS, "current": sorted(current), "expected": sorted(_HEADS)}
    except Exception as exc:
        db.rollback()
        checks["migrations"] = {"ok": False, "error": type(exc).__name__}
    storage = Path(settings.paper_storage_dir)
    try:
        storage.mkdir(parents=True, exist_ok=True)
        probe = storage / f".ready-{uuid.uuid4().hex}"
        probe.write_bytes(b"ok")
        probe.unlink()
        usage = shutil.disk_usage(storage)
        free_mb = usage.free // (1024 * 1024)
        checks["storage"] = {"ok": free_mb >= settings.min_free_disk_mb, "free_mb": free_mb, "min_free_mb": settings.min_free_disk_mb}
    except OSError as exc:
        checks["storage"] = {"ok": False, "error": type(exc).__name__}
    worker = worker_status()
    if worker.get("enabled"):
        last = worker.get("last_loop_at")
        fresh = bool(last) and datetime.now(UTC) - datetime.fromisoformat(last) < timedelta(seconds=max(30, settings.job_stale_seconds))
        checks["job_worker"] = {"ok": bool(worker.get("alive")) and fresh, **worker}
    else:
        checks["job_worker"] = {"ok": True, "enabled": False}
    return checks


# ------------------------------------------------------------------------------ endpoints

from app.dependencies import DbSession, require_platform_admin  # noqa: E402  (avoid an import cycle at module load)
from app.models import ConferenceSyncRun, GenerationJob, User  # noqa: E402

router = APIRouter(tags=["system"])
PlatformAdmin = Annotated[User, Depends(require_platform_admin())]


@router.get("/health/ready")
def ready(db: DbSession) -> JSONResponse:
    checks = run_checks(db)
    ok = all(check["ok"] for check in checks.values())
    return JSONResponse(
        status_code=200 if ok else 503,
        content={"status": "ready" if ok else "not_ready", "checks": {name: "ok" if check["ok"] else "fail" for name, check in checks.items()}},
    )


@router.get("/platform-admin/monitoring")
def monitoring(db: DbSession, _: PlatformAdmin) -> dict:
    from app.generation_jobs import queue_stats

    checks = run_checks(db)
    since = datetime.now(UTC) - timedelta(hours=24)
    failed_24h = db.scalar(select(func.count()).select_from(GenerationJob).where(GenerationJob.status == "failed", GenerationJob.finished_at >= since))
    last_sync = db.scalar(select(ConferenceSyncRun).order_by(ConferenceSyncRun.started_at.desc()).limit(1))
    return {
        "status": "ready" if all(check["ok"] for check in checks.values()) else "not_ready",
        "checks": checks,
        "jobs": {**queue_stats(db), "failed_last_24h": failed_24h or 0},
        "errors": errors.snapshot(),
        "last_conference_sync": None
        if last_sync is None
        else {"status": last_sync.status, "finished_at": last_sync.finished_at.isoformat() if last_sync.finished_at else None},
        "alerts_configured": bool(get_settings().alert_webhook_url.strip()),
    }
