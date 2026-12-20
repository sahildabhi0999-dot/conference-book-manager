"""Request IDs, structured logs without sensitive data, error tracking, readiness, alerts."""

import json
import logging

import pytest
from fastapi import APIRouter

from app import observability
from app.bootstrap_platform_admin import create_first_platform_admin
from app.main import app
from factories import DEFAULT_PASSWORD, auth_headers, email_for, register_university

boom = APIRouter()


@boom.get("/__test/boom")
def _boom() -> None:
    raise RuntimeError("secret-detail owner@example.com")


app.include_router(boom)


def _json_lines(caplog) -> list[dict]:
    formatter = observability.JsonFormatter()
    return [json.loads(formatter.format(record)) for record in caplog.records]


def test_every_response_has_a_request_id_and_a_clean_access_log(client, caplog) -> None:
    caplog.set_level(logging.INFO)
    response = client.get("/health?token=should-not-appear", headers={"X-Request-ID": "trace-1234abcd"})
    assert response.headers["X-Request-ID"] == "trace-1234abcd"
    generated = client.get("/health", headers={"X-Request-ID": "bad id with spaces"}).headers["X-Request-ID"]
    assert len(generated) == 32 and " " not in generated
    access = [line for line in _json_lines(caplog) if line["logger"] == "cbm.access"]
    first = access[0]
    assert first["request_id"] == "trace-1234abcd" and first["status"] == 200 and first["path"] == "/health"
    assert "should-not-appear" not in json.dumps(access) and "duration_ms" in first


def test_sensitive_fields_are_redacted_and_passwords_never_logged(client, caplog) -> None:
    caplog.set_level(logging.INFO)
    logging.getLogger("cbm.test").info("x", extra={"password": "hunter2", "smtp_password": "p", "auth_token": "t", "count": 3})
    line = next(line for line in _json_lines(caplog) if line["logger"] == "cbm.test")
    assert line["password"] == line["smtp_password"] == line["auth_token"] == "[redacted]" and line["count"] == 3
    register_university(client, "obs-a")
    client.post("/auth/login", json={"email": email_for("obs-a"), "password": "Wrong-password-123"})
    assert "Wrong-password-123" not in caplog.text and DEFAULT_PASSWORD not in caplog.text


def test_unhandled_errors_are_tracked_hidden_and_alerted(client, caplog, monkeypatch) -> None:
    sent = []
    monkeypatch.setattr(observability, "_post", lambda url, payload: sent.append(payload))
    monkeypatch.setenv("ALERT_WEBHOOK_URL", "https://hooks.example.com/x")
    observability.get_settings.cache_clear()
    observability._alert_last.clear()
    before = observability.errors.total
    caplog.set_level(logging.INFO)
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(observability.threading, "Thread", lambda target, args, daemon: type("T", (), {"start": lambda self: target(*args)})())
        first = client.get("/__test/boom")
        second = client.get("/__test/boom")
    body = first.json()
    assert first.status_code == 500 and body["request_id"] == first.headers["X-Request-ID"]
    assert "secret-detail" not in first.text and first.headers["X-Content-Type-Options"] == "nosniff"
    assert observability.errors.total == before + 2
    recent = observability.errors.snapshot()["recent"][0]
    assert recent["type"] == "RuntimeError" and recent["where"] == "GET /__test/boom" and "secret" not in json.dumps(recent)
    assert len(sent) == 1 and "RuntimeError" in sent[0]["text"]  # second alert throttled
    assert second.status_code == 500
    observability.get_settings.cache_clear()


def test_readiness_is_public_but_minimal_and_details_are_admin_only(client, db) -> None:
    ready = client.get("/health/ready")
    body = ready.json()
    assert set(body["checks"]) == {"database", "migrations", "storage", "job_worker"}
    assert all(value in ("ok", "fail") for value in body["checks"].values())
    owner = register_university(client, "obs-b")
    assert client.get("/platform-admin/monitoring", headers=auth_headers(owner)).status_code == 403
    create_first_platform_admin(db, "ops@example.com", DEFAULT_PASSWORD)
    admin = client.post("/auth/login", json={"email": "ops@example.com", "password": DEFAULT_PASSWORD}).json()["access_token"]
    details = client.get("/platform-admin/monitoring", headers=auth_headers(admin)).json()
    assert details["checks"]["database"]["ok"] is True and "latency_ms" in details["checks"]["database"]
    assert {"queued", "running", "failed_last_24h"} <= set(details["jobs"])
    assert "last_hour" in details["errors"]


def test_readiness_reports_storage_problems(client, monkeypatch) -> None:
    monkeypatch.setenv("MIN_FREE_DISK_MB", str(10**12))
    observability.get_settings.cache_clear()
    try:
        response = client.get("/health/ready")
        assert response.status_code == 503 and response.json()["checks"]["storage"] == "fail"
    finally:
        observability.get_settings.cache_clear()


def test_email_addresses_are_masked() -> None:
    assert observability.mask_email("jane.doe@uni.example.edu") == "j***@uni.example.edu"
    assert observability.mask_email(None) == "***"
