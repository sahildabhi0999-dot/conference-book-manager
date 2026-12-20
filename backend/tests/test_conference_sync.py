"""Conference source sync, tested against a stand-in source database.

The stand-in table below is invented test data for this file only. The real source schema is
unknown; the application never assumes it (the operator's query maps it with column aliases).
"""

import sqlite3
from datetime import date

import pytest
from sqlalchemy import select

from app.bootstrap_platform_admin import create_first_platform_admin
from app.config import get_settings
from app.conference_sync import SourceError, validate_query
from app.models import AuditEvent, Conference, ConferenceSyncRun
from factories import DEFAULT_PASSWORD, auth_headers, create_conference, register_university, university_id_for

BASE = "/platform-admin/conference-source"
QUERY = (
    "SELECT event_code AS external_id, event_name AS title, starts_on AS year, org_code AS university_key, "
    "CASE status WHEN 'cancelled' THEN 0 ELSE 1 END AS is_active, venue FROM stand_in_events"
)


@pytest.fixture()
def source(tmp_path, monkeypatch):
    path = tmp_path / "source.sqlite"
    connection = sqlite3.connect(path)
    connection.execute("CREATE TABLE stand_in_events (event_code TEXT, event_name TEXT, starts_on TEXT, org_code TEXT, status TEXT, venue TEXT)")
    connection.commit()

    def put(*rows):
        connection.execute("DELETE FROM stand_in_events")
        connection.executemany("INSERT INTO stand_in_events VALUES (?, ?, ?, ?, ?, ?)", rows)
        connection.commit()

    monkeypatch.setenv("CONFERENCE_SOURCE_URL", f"sqlite:///file:{path}?mode=ro&uri=true")
    monkeypatch.setenv("CONFERENCE_SOURCE_QUERY", QUERY)
    monkeypatch.setenv("CONFERENCE_SOURCE_SYSTEM", "stand-in")
    monkeypatch.setenv("CONFERENCE_SOURCE_UNIVERSITY_MAP", '{"ORG-A": "sync-a"}')
    get_settings.cache_clear()
    yield put
    connection.close()
    get_settings.cache_clear()


@pytest.fixture()
def admin(client, db):
    create_first_platform_admin(db, "platform-admin@example.com", DEFAULT_PASSWORD)
    token = client.post("/auth/login", json={"email": "platform-admin@example.com", "password": DEFAULT_PASSWORD}).json()["access_token"]
    return auth_headers(token)


def _preview(client, admin):
    response = client.post(f"{BASE}/preview", headers=admin)
    assert response.status_code == 200, response.text
    return response.json()


def _sync(client, admin, plan_hash):
    return client.post(f"{BASE}/sync", headers=admin, json={"plan_hash": plan_hash})


def test_preview_then_sync_creates_updates_and_never_deletes(client, db, source, admin) -> None:
    owner = register_university(client, "sync-a")
    uid = university_id_for(client, owner)
    manual = create_conference(db, university_id=uid, external_id="hand-made")  # created by hand, other source system
    source(
        ("C1", "Alpha Symposium", "2026", "ORG-A", "open", "Hall 1"),
        ("C2", "Beta Workshop", str(date(2025, 5, 1)), "ORG-A", "open", None),
        ("C3", "Gamma Day", "2026", "ORG-A", "cancelled", None),
        ("X1", "Somebody else's", "2026", "ORG-Z", "open", None),
        ("", "No id", "2026", "ORG-A", "open", None),
    )
    plan = _preview(client, admin)
    assert plan["counts"] == {**plan["counts"], "create": 3, "invalid": 1, "unmatched": 1, "deactivate": 0}
    assert plan["unmatched_keys"] == {"ORG-Z": 1} and plan["can_sync"]
    assert db.scalar(select(Conference).where(Conference.source_system == "stand-in")) is None  # preview changes nothing

    done = _sync(client, admin, plan["plan_hash"])
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "succeeded" and done.json()["counts"]["create"] == 3
    rows = {c.source_external_id: c for c in db.scalars(select(Conference).where(Conference.source_system == "stand-in"))}
    assert rows["C1"].title == "Alpha Symposium" and rows["C1"].source_payload == {"venue": "Hall 1"}
    assert rows["C2"].year == 2025 and rows["C3"].is_active is False
    # University staff see synced active conferences next to the hand-made one.
    titles = {c["title"] for c in client.get("/conferences", headers=auth_headers(owner)).json()}
    assert {"Alpha Symposium", "Beta Workshop", manual.title} <= titles and "Gamma Day" not in titles

    # Next sync: C1 renamed, C2 gone from the source, C3 back to open.
    source(
        ("C1", "Alpha Symposium 2026", "2026", "ORG-A", "open", "Hall 2"),
        ("C3", "Gamma Day", "2026", "ORG-A", "open", None),
    )
    plan = _preview(client, admin)
    assert plan["counts"]["update"] == 1 and plan["counts"]["deactivate"] == 1 and plan["counts"]["reactivate"] == 1
    assert plan["deactivate"][0]["reason"] == "missing_from_source"
    assert _sync(client, admin, plan["plan_hash"]).status_code == 200
    db.expire_all()
    rows = {c.source_external_id: c for c in db.scalars(select(Conference).where(Conference.source_system == "stand-in"))}
    assert len(rows) == 3  # nothing deleted
    assert rows["C1"].title == "Alpha Symposium 2026" and rows["C2"].is_active is False and rows["C3"].is_active is True
    assert db.get(Conference, manual.id).is_active is True  # hand-made conference untouched
    assert db.scalar(select(AuditEvent.id).where(AuditEvent.action == "platform_admin.conference.sync"))
    assert db.scalar(select(ConferenceSyncRun.status)) == "succeeded"


def test_manual_deactivation_is_respected(client, db, source, admin) -> None:
    register_university(client, "sync-a")
    source(("C1", "Alpha", "2026", "ORG-A", "open", None))
    assert _sync(client, admin, _preview(client, admin)["plan_hash"]).status_code == 200
    conference = db.scalar(select(Conference).where(Conference.source_external_id == "C1"))
    conference.is_active = False  # an administrator hid it
    db.commit()
    plan = _preview(client, admin)
    assert plan["counts"]["reactivate"] == 0 and plan["counts"]["kept_inactive"] == 1 and not plan["can_sync"]


def test_sync_refuses_when_source_changed_after_preview(client, db, source, admin) -> None:
    register_university(client, "sync-a")
    source(("C1", "Alpha", "2026", "ORG-A", "open", None))
    plan = _preview(client, admin)
    source(("C1", "Alpha renamed", "2026", "ORG-A", "open", None))
    response = _sync(client, admin, plan["plan_hash"])
    assert response.status_code == 409 and "Preview again" in response.json()["detail"]
    assert db.scalar(select(Conference).where(Conference.source_system == "stand-in")) is None


def test_empty_source_never_deactivates_everything(client, db, source, admin) -> None:
    register_university(client, "sync-a")
    source(("C1", "Alpha", "2026", "ORG-A", "open", None))
    assert _sync(client, admin, _preview(client, admin)["plan_hash"]).status_code == 200
    source()  # the query suddenly returns nothing (wrong filter, empty table, …)
    plan = _preview(client, admin)
    assert plan["counts"]["deactivate"] == 1 and plan["can_sync"] is False and plan["warnings"]
    assert _sync(client, admin, plan["plan_hash"]).status_code == 409
    assert db.scalar(select(Conference.is_active).where(Conference.source_external_id == "C1")) is True


def test_duplicates_and_bad_values_are_reported_not_imported(client, db, source, admin) -> None:
    register_university(client, "sync-a")
    source(
        ("D1", "One", "2026", "ORG-A", "open", None),
        ("D1", "One again", "2026", "ORG-A", "open", None),
        ("Y1", "Bad year", "next year", "ORG-A", "open", None),
        ("T1", "   ", "2026", "ORG-A", "open", None),
    )
    plan = _preview(client, admin)
    assert plan["counts"]["create"] == 0 and plan["counts"]["invalid"] == 3
    problems = " ".join(" ".join(item["problems"]) for item in plan["invalid"])
    assert "duplicate" in problems and "year" in problems and "title" in problems


def test_configuration_errors_are_clear_and_do_not_leak_credentials(client, db, admin, monkeypatch) -> None:
    get_settings.cache_clear()
    status = client.get(BASE, headers=admin).json()
    assert status["configured"] is False
    assert client.post(f"{BASE}/preview", headers=admin).status_code == 502

    monkeypatch.setenv("CONFERENCE_SOURCE_URL", "postgresql+psycopg://reader:s3cret-value@127.0.0.1:1/nowhere")
    monkeypatch.setenv("CONFERENCE_SOURCE_QUERY", "SELECT 1 AS external_id")
    monkeypatch.setenv("CONFERENCE_SOURCE_TIMEOUT_SECONDS", "2")
    get_settings.cache_clear()
    status = client.get(BASE, headers=admin)
    assert status.json()["configured"] is True and "s3cret" not in status.text
    failed = client.post(f"{BASE}/preview", headers=admin)
    assert failed.status_code == 502 and "s3cret" not in failed.text and "Could not read" in failed.json()["detail"]
    get_settings.cache_clear()


def test_missing_columns_are_named(client, db, source, admin, monkeypatch) -> None:
    monkeypatch.setenv("CONFERENCE_SOURCE_QUERY", "SELECT event_code AS external_id, event_name AS title FROM stand_in_events")
    get_settings.cache_clear()
    response = client.post(f"{BASE}/preview", headers=admin)
    assert response.status_code == 502 and "year, university_key" in response.json()["detail"]


@pytest.mark.parametrize(
    "query",
    ["DELETE FROM stand_in_events", "SELECT 1; DROP TABLE x", "UPDATE t SET a=1", "  ", "INSERT INTO t SELECT 1"],
)
def test_only_single_select_statements_are_accepted(query) -> None:
    with pytest.raises(SourceError):
        validate_query(query)


def test_only_platform_admins_reach_the_source(client, db, source) -> None:
    owner = register_university(client, "sync-a")
    for method, path in (("get", BASE), ("post", f"{BASE}/preview"), ("post", f"{BASE}/sync")):
        response = getattr(client, method)(path, headers=auth_headers(owner), **({"json": {"plan_hash": "0" * 64}} if path.endswith("sync") else {}))
        assert response.status_code == 403
