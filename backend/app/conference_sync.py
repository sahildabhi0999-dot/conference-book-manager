"""Read-only synchronisation of conferences from an institution-owned database.

How it works
------------
* The operator sets CONFERENCE_SOURCE_URL (a read-only login) and CONFERENCE_SOURCE_QUERY, a single
  SELECT written against *their* schema that returns these column aliases:

      external_id     stable identifier of the conference in the source
      title           conference title
      year            a year (or a date/datetime; its year is used)
      university_key  which university the conference belongs to
      is_active       optional; missing or NULL means active

  Any further columns are stored as source details. Nothing here assumes table or column names.
* university_key is matched to a university slug here, optionally through
  CONFERENCE_SOURCE_UNIVERSITY_MAP (a JSON object {"source key": "slug"}).
* The source is only ever read: the connection is opened read-only (PostgreSQL
  default_transaction_read_only plus SET TRANSACTION READ ONLY), the transaction is always rolled
  back, and a statement timeout and row limit apply.
* A platform admin first previews the plan, then syncs. The sync re-reads the source and only runs if
  the plan is still exactly what was previewed (plan_hash).
* Conferences are never deleted. Ones that disappear from the source, or that the source marks
  inactive, are deactivated; they are re-activated only if the sync deactivated them. Conferences
  created by hand (no source, or another source system) are never touched.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError, DBAPIError, NoSuchModuleError, ProgrammingError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from app.config import Settings, get_settings
from app.dependencies import DbSession, require_platform_admin
from app.models import AuditEvent, Conference, ConferenceSyncRun, University, User

logger = logging.getLogger("cbm.conference_sync")
router = APIRouter(prefix="/platform-admin/conference-source", tags=["platform-admin"])
PlatformAdmin = Annotated[User, Depends(require_platform_admin())]

REQUIRED_COLUMNS = ("external_id", "title", "year", "university_key")
SYNC_MARKER = "_cbm_sync"
SAMPLE_LIMIT = 100
_TRUE = {"1", "true", "t", "yes", "y", "active", "on"}
_FALSE = {"0", "false", "f", "no", "n", "inactive", "off"}
_local_lock = threading.Lock()


class SourceError(Exception):
    """The source could not be read; the message is safe to show to a platform admin."""


# ------------------------------------------------------------------------------ reading the source


def is_configured(settings: Settings) -> bool:
    return bool(settings.conference_source_url.strip() and settings.conference_source_query.strip())


def validate_query(query: str) -> str:
    cleaned = query.strip().rstrip(";").strip()
    if not cleaned:
        raise SourceError("CONFERENCE_SOURCE_QUERY is empty.")
    if ";" in cleaned:
        raise SourceError("CONFERENCE_SOURCE_QUERY must be a single statement.")
    if not re.match(r"(?is)^\s*(select|with)\b", cleaned):
        raise SourceError("CONFERENCE_SOURCE_QUERY must be a SELECT (or WITH … SELECT) statement.")
    return cleaned


def fetch_source_rows(settings: Settings) -> list[dict[str, Any]]:
    """Run the configured query read-only and return the rows as dictionaries."""
    if not is_configured(settings):
        raise SourceError("The conference source is not configured (CONFERENCE_SOURCE_URL and CONFERENCE_SOURCE_QUERY).")
    query = validate_query(settings.conference_source_query)
    try:
        url = make_url(settings.conference_source_url.strip())
    except ArgumentError as exc:
        raise SourceError("CONFERENCE_SOURCE_URL is not a valid database URL.") from exc
    timeout_ms = settings.conference_source_timeout_seconds * 1000
    connect_args: dict[str, Any] = {}
    is_postgres = url.get_backend_name() == "postgresql"
    if is_postgres:
        connect_args = {
            "options": f"-c default_transaction_read_only=on -c statement_timeout={timeout_ms}",
            "connect_timeout": min(settings.conference_source_timeout_seconds, 30),
        }
    try:
        engine = create_engine(url, poolclass=NullPool, connect_args=connect_args)
    except (NoSuchModuleError, ArgumentError, ImportError) as exc:
        raise SourceError(f"The database driver for '{url.get_backend_name()}' is not installed in this deployment.") from exc
    safe_url = url.render_as_string(hide_password=True)
    try:
        with engine.connect() as connection:
            transaction = connection.begin()
            try:
                if is_postgres:
                    connection.exec_driver_sql("SET TRANSACTION READ ONLY")
                result = connection.execute(text(query))
                columns = [str(name).lower() for name in result.keys()]
                rows = result.fetchmany(settings.conference_source_max_rows + 1)
            finally:
                transaction.rollback()
    except ProgrammingError as exc:
        first_line = str(getattr(exc, "orig", exc)).strip().splitlines()[0][:300]
        logger.warning("conference source query failed", extra={"source": safe_url, "error_type": type(exc).__name__})
        raise SourceError(f"The source rejected the query: {first_line}") from exc
    except DBAPIError as exc:
        sqlstate = getattr(getattr(exc, "orig", None), "sqlstate", None)
        logger.warning("conference source read failed", extra={"source": safe_url, "error_type": type(exc).__name__, "sqlstate": sqlstate})
        if sqlstate == "25006":
            raise SourceError("The query tried to change data. The conference source is only ever read; nothing was changed.") from exc
        if sqlstate == "57014":
            raise SourceError(
                f"The query took longer than {settings.conference_source_timeout_seconds} s and was stopped "
                "(CONFERENCE_SOURCE_TIMEOUT_SECONDS)."
            ) from exc
        raise SourceError("Could not read the conference source. Check the address, credentials and network access.") from exc
    finally:
        engine.dispose()
    if len(rows) > settings.conference_source_max_rows:
        raise SourceError(
            f"The source returned more than {settings.conference_source_max_rows} rows. "
            "Narrow the query or raise CONFERENCE_SOURCE_MAX_ROWS."
        )
    missing = [name for name in REQUIRED_COLUMNS if name not in columns]
    if missing:
        raise SourceError("The query result is missing these columns: " + ", ".join(missing) + ". Use column aliases (… AS external_id).")
    return [dict(zip(columns, row, strict=True)) for row in rows]


# ------------------------------------------------------------------------------ normalising rows


def _json_safe(value: Any) -> Any:
    if value is None or isinstance(value, bool | int | float | str):
        return value
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, bytes | bytearray | memoryview):
        return None
    if isinstance(value, list | tuple):
        return [_json_safe(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    return str(value)


def _year(value: Any) -> int | None:
    if isinstance(value, datetime | date):
        return value.year
    if isinstance(value, bool):
        return None
    if isinstance(value, int | Decimal):
        number = int(value)
    elif isinstance(value, float) and value.is_integer():
        number = int(value)
    elif isinstance(value, str) and (match := re.fullmatch(r"\s*(\d{4})(?:-\d{2}-\d{2}(?:[T ][\d:.+\-Z]*)?)?\s*", value)):
        number = int(match.group(1))  # "2026" or an ISO date/datetime such as "2026-05-01"
    else:
        return None
    return number if 1000 <= number <= 9999 else None


def _active(value: Any) -> bool | None:
    if value is None:
        return True
    if isinstance(value, bool):
        return value
    if isinstance(value, int | Decimal) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in _TRUE:
            return True
        if lowered in _FALSE:
            return False
    return None


@dataclass
class SourceRecord:
    university_id: str
    university_slug: str
    external_id: str
    title: str
    year: int
    is_active: bool
    payload: dict


@dataclass
class Plan:
    source_system: str
    rows_read: int = 0
    records: list[SourceRecord] = field(default_factory=list)
    create: list[dict] = field(default_factory=list)
    update: list[dict] = field(default_factory=list)
    deactivate: list[dict] = field(default_factory=list)
    reactivate: list[dict] = field(default_factory=list)
    unchanged: int = 0
    kept_inactive: list[dict] = field(default_factory=list)
    invalid: list[dict] = field(default_factory=list)
    unmatched: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    @property
    def plan_hash(self) -> str:
        actions = {
            "create": sorted((item["university_id"], item["external_id"], item["title"], item["year"], item["is_active"]) for item in self.create),
            "update": sorted((item["conference_id"], json.dumps(item["changes"], sort_keys=True)) for item in self.update),
            "deactivate": sorted((item["conference_id"], item["reason"]) for item in self.deactivate),
            "reactivate": sorted(item["conference_id"] for item in self.reactivate),
        }
        return hashlib.sha256(json.dumps(actions, sort_keys=True, default=str).encode()).hexdigest()

    @property
    def can_sync(self) -> bool:
        return bool(self.records) and any((self.create, self.update, self.deactivate, self.reactivate))

    def summary(self, sample: bool = True) -> dict:
        def cut(items: list) -> list:
            return items[:SAMPLE_LIMIT] if sample else items

        return {
            "source_system": self.source_system,
            "rows_read": self.rows_read,
            "counts": {
                "create": len(self.create),
                "update": len(self.update),
                "deactivate": len(self.deactivate),
                "reactivate": len(self.reactivate),
                "unchanged": self.unchanged,
                "kept_inactive": len(self.kept_inactive),
                "invalid": len(self.invalid),
                "unmatched": sum(self.unmatched.values()),
            },
            "create": cut(self.create),
            "update": cut(self.update),
            "deactivate": cut(self.deactivate),
            "reactivate": cut(self.reactivate),
            "kept_inactive": cut(self.kept_inactive),
            "invalid": cut(self.invalid),
            "unmatched_keys": dict(sorted(self.unmatched.items())[:SAMPLE_LIMIT]),
            "warnings": self.warnings,
            "plan_hash": self.plan_hash,
            "can_sync": self.can_sync,
        }


def _university_map(settings: Settings) -> dict[str, str]:
    raw = settings.conference_source_university_map.strip()
    if not raw:
        return {}
    try:
        mapping = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SourceError("CONFERENCE_SOURCE_UNIVERSITY_MAP must be a JSON object.") from exc
    if not isinstance(mapping, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in mapping.items()):
        raise SourceError("CONFERENCE_SOURCE_UNIVERSITY_MAP must map text keys to university slugs.")
    return {key.strip(): value.strip() for key, value in mapping.items()}


def build_plan(db: Session, rows: list[dict[str, Any]], settings: Settings) -> Plan:
    system = settings.conference_source_system
    plan = Plan(source_system=system, rows_read=len(rows))
    mapping = _university_map(settings)
    universities = {university.slug: university for university in db.scalars(select(University))}
    seen: set[tuple[str, str]] = set()  # (university_id, external_id) present in the source, even if invalid
    first_row: dict[tuple[str, str], int] = {}

    for index, row in enumerate(rows, start=1):
        key = "" if row.get("university_key") is None else str(row["university_key"]).strip()
        external_id = "" if row.get("external_id") is None else str(row["external_id"]).strip()
        slug = mapping.get(key, key)
        university = universities.get(slug)
        if university is None:
            plan.unmatched[key or "(empty)"] = plan.unmatched.get(key or "(empty)", 0) + 1
            continue
        if external_id:
            seen.add((university.id, external_id))
        problems = []
        if not external_id or len(external_id) > 255:
            problems.append("external_id is empty or longer than 255 characters")
        title = "" if row.get("title") is None else " ".join(str(row["title"]).split())
        if not title or len(title) > 500:
            problems.append("title is empty or longer than 500 characters")
        year = _year(row.get("year"))
        if year is None:
            problems.append("year is not a four-digit year or a date")
        active = _active(row.get("is_active"))
        if active is None:
            problems.append("is_active is not true/false")
        identity = (university.id, external_id)
        if external_id and identity in first_row:
            problems.append(f"duplicate external_id (also on row {first_row[identity]})")
        elif external_id:
            first_row[identity] = index
        if problems:
            plan.invalid.append({"row": index, "university": university.slug, "external_id": external_id or None, "problems": problems})
            continue
        extras = {name: _json_safe(value) for name, value in row.items() if name not in REQUIRED_COLUMNS and name != "is_active"}
        plan.records.append(SourceRecord(university.id, university.slug, external_id, title, year, bool(active), extras))

    # A row that was flagged as duplicate removes the first occurrence too: the source is ambiguous.
    duplicates = {(i["university"], i["external_id"]) for i in plan.invalid if any(p.startswith("duplicate") for p in i["problems"])}
    if duplicates:
        plan.records = [r for r in plan.records if (r.university_slug, r.external_id) not in duplicates]

    existing = {
        (conference.university_id, conference.source_external_id): conference
        for conference in db.scalars(select(Conference).where(Conference.source_system == system))
    }
    slugs = {university.id: university.slug for university in universities.values()}

    for record in plan.records:
        conference = existing.get((record.university_id, record.external_id))
        base = {"university": record.university_slug, "external_id": record.external_id, "title": record.title, "year": record.year}
        if conference is None:
            plan.create.append({**base, "university_id": record.university_id, "is_active": record.is_active})
            continue
        changes: dict[str, Any] = {}
        if conference.title != record.title:
            changes["title"] = [conference.title, record.title]
        if conference.year != record.year:
            changes["year"] = [conference.year, record.year]
        if changes:
            plan.update.append({**base, "conference_id": conference.id, "changes": changes})
        marker = (conference.source_payload or {}).get(SYNC_MARKER) or {}
        if conference.is_active and not record.is_active:
            plan.deactivate.append({**base, "conference_id": conference.id, "reason": "inactive_in_source"})
        elif not conference.is_active and record.is_active:
            if marker.get("deactivated"):
                plan.reactivate.append({**base, "conference_id": conference.id})
            else:
                plan.kept_inactive.append({**base, "conference_id": conference.id, "reason": "deactivated by an administrator"})
        elif not changes:
            plan.unchanged += 1

    for (university_id, external_id), conference in existing.items():
        if (university_id, external_id) in seen or not conference.is_active:
            continue
        plan.deactivate.append(
            {
                "university": slugs.get(university_id, university_id),
                "external_id": external_id,
                "title": conference.title,
                "year": conference.year,
                "conference_id": conference.id,
                "reason": "missing_from_source",
            }
        )

    if not plan.records:
        plan.warnings.append("No usable rows were read from the source, so nothing can be synchronised.")
    if plan.unmatched:
        plan.warnings.append(
            f"{sum(plan.unmatched.values())} row(s) name a university_key that matches no university here; they are skipped. "
            "Use CONFERENCE_SOURCE_UNIVERSITY_MAP or create the university first."
        )
    source_count = len(existing)
    missing = sum(1 for item in plan.deactivate if item["reason"] == "missing_from_source")
    if source_count >= 10 and missing > source_count / 2:
        plan.warnings.append(
            f"{missing} of {source_count} synchronised conferences would be deactivated because they are missing from the source. "
            "Check the query before syncing."
        )
    return plan


# ------------------------------------------------------------------------------ applying a plan


def _acquire_lock(db: Session) -> bool:
    if db.get_bind().dialect.name == "postgresql":
        return bool(db.scalar(text("SELECT pg_try_advisory_xact_lock(hashtext('cbm-conference-sync'))")))
    return True


def apply_plan(db: Session, plan: Plan, actor: User) -> dict:
    now = datetime.now(UTC)
    by_key = {(r.university_id, r.external_id): r for r in plan.records}
    per_university: dict[str, dict[str, int]] = {}

    def bump(university_id: str, action: str) -> None:
        per_university.setdefault(university_id, {}).setdefault(action, 0)
        per_university[university_id][action] += 1

    for item in plan.create:
        record = by_key[(item["university_id"], item["external_id"])]
        db.add(
            Conference(
                university_id=record.university_id,
                source_system=plan.source_system,
                source_external_id=record.external_id,
                title=record.title,
                year=record.year,
                is_active=record.is_active,
                source_payload=record.payload
                if record.is_active
                else {**record.payload, SYNC_MARKER: {"deactivated": "inactive_in_source", "at": now.isoformat()}},
                source_synced_at=now,
            )
        )
        bump(record.university_id, "created")

    conferences = {
        conference.id: conference
        for conference in db.scalars(select(Conference).where(Conference.source_system == plan.source_system))
    }
    deactivate = {item["conference_id"]: item["reason"] for item in plan.deactivate}
    reactivate = {item["conference_id"] for item in plan.reactivate}
    updated = {item["conference_id"] for item in plan.update}

    for conference in conferences.values():
        record = by_key.get((conference.university_id, conference.source_external_id))
        marker = (conference.source_payload or {}).get(SYNC_MARKER)
        if record is not None:
            conference.title = record.title
            conference.year = record.year
            conference.source_payload = dict(record.payload)
            conference.source_synced_at = now
            if marker and conference.id not in reactivate:
                conference.source_payload[SYNC_MARKER] = marker
            if conference.id in updated:
                bump(conference.university_id, "updated")
        if conference.id in deactivate:
            conference.is_active = False
            conference.source_payload = {**(conference.source_payload or {}), SYNC_MARKER: {"deactivated": deactivate[conference.id], "at": now.isoformat()}}
            bump(conference.university_id, "deactivated")
        elif conference.id in reactivate:
            conference.is_active = True
            bump(conference.university_id, "reactivated")

    for university_id, counts in per_university.items():
        db.add(
            AuditEvent(
                university_id=university_id,
                actor_user_id=actor.id,
                action="platform_admin.conference.sync",
                entity_type="conference_source",
                entity_id=plan.plan_hash[:36],
                details={"source_system": plan.source_system, **counts},
            )
        )
    return plan.summary(sample=False)["counts"]


# ------------------------------------------------------------------------------ endpoints


class SyncRequest(BaseModel):
    plan_hash: str = Field(min_length=64, max_length=64)


def _run_dict(run: ConferenceSyncRun) -> dict:
    return {
        "id": run.id,
        "status": run.status,
        "counts": run.counts,
        "error": run.error,
        "started_at": run.started_at.isoformat() if run.started_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }


def _plan_or_error(db: Session) -> Plan:
    settings = get_settings()
    try:
        return build_plan(db, fetch_source_rows(settings), settings)
    except SourceError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


@router.get("")
def source_status(db: DbSession, _: PlatformAdmin) -> dict:
    settings = get_settings()
    runs = db.scalars(select(ConferenceSyncRun).order_by(ConferenceSyncRun.started_at.desc()).limit(5))
    # Never return the URL itself: it contains the source credentials.
    return {
        "configured": is_configured(settings),
        "url_configured": bool(settings.conference_source_url.strip()),
        "query_configured": bool(settings.conference_source_query.strip()),
        "source_system": settings.conference_source_system,
        "recent_runs": [_run_dict(run) for run in runs],
    }


@router.post("/preview")
def preview(db: DbSession, _: PlatformAdmin) -> dict:
    plan = _plan_or_error(db)
    db.rollback()
    return plan.summary()


@router.post("/sync")
def sync(payload: SyncRequest, db: DbSession, actor: PlatformAdmin) -> dict:
    settings = get_settings()
    if not _local_lock.acquire(blocking=False):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A synchronisation is already running.")
    try:
        if not _acquire_lock(db):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A synchronisation is already running.")
        plan = _plan_or_error(db)
        if plan.plan_hash != payload.plan_hash:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The source or the conferences changed since the preview. Preview again before syncing.",
            )
        if not plan.records:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No usable rows were read from the source; nothing was changed.")
        run = ConferenceSyncRun(source_system=settings.conference_source_system, status="running", counts={}, actor_user_id=actor.id)
        try:
            counts = apply_plan(db, plan, actor)
            run.status = "succeeded"
            run.counts = counts
            run.finished_at = datetime.now(UTC)
            db.add(run)
            db.commit()
        except Exception as exc:
            db.rollback()
            logger.exception("conference sync failed")
            from app.observability import alert

            alert("conference-sync", f"Conference sync from {settings.conference_source_system} failed ({type(exc).__name__}); nothing was changed.")
            failed = ConferenceSyncRun(
                source_system=settings.conference_source_system,
                status="failed",
                counts={},
                error=type(exc).__name__,
                actor_user_id=actor.id,
                finished_at=datetime.now(UTC),
            )
            db.add(failed)
            db.commit()
            raise HTTPException(status_code=500, detail="The synchronisation failed and nothing was changed.") from exc
        logger.info("conference sync finished", extra={"counts": counts})
        db.refresh(run)
        return _run_dict(run)
    finally:
        _local_lock.release()
