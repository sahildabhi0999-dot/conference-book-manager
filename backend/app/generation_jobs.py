"""Background book generation: persistent jobs, progress, cancellation, retry and recovery.

Architecture (deliberately simple; no Redis or separate queue service):

* Jobs are rows in the ``generation_jobs`` table, so their status survives restarts and is shared
  by every API process.
* Each API process runs one worker thread (``JobWorker``). It claims the oldest queued job with
  ``SELECT ... FOR UPDATE SKIP LOCKED`` (PostgreSQL), so two processes never take the same job.
* A partial unique index allows only one queued/running job per conference and book type, which
  prevents duplicate builds from double clicks or parallel requests.
* The renderer reports progress per page; the worker stores it (throttled), refreshes a heartbeat
  and checks for a cancel request at the same time.
* A job whose heartbeat stops (the process died or was restarted) is put back in the queue once;
  after a second interruption it fails with a clear message.
* Builds share the per-process generation slot with the immediate endpoint, so memory use stays
  bounded (GENERATE_MAX_CONCURRENT).
"""

from __future__ import annotations

import logging
import os
import socket
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.book_generation import (
    BOOK_TYPES,
    GenerateRequest,
    GenerationCancelled,
    GenerationFailed,
    _dict as download_dict,
    _slots,
    build_book,
)
from app.config import get_settings
from app.dependencies import CurrentMembership, DbSession, current_membership, require_roles
from app.models import Conference, GeneratedBook, GenerationJob, Role, User
from app.papers import _require_conference

logger = logging.getLogger(__name__)
router = APIRouter(tags=["generation jobs"])
AnyMembership = Annotated[CurrentMembership, Depends(current_membership)]
EditMembership = Annotated[CurrentMembership, Depends(require_roles(Role.OWNER, Role.EDITOR))]

ACTIVE = ("queued", "running")
WORKER_ID = f"{socket.gethostname()}:{os.getpid()}"[:100]
MAX_ATTEMPTS = 2  # one automatic retry after an interruption (process restart or crash)
PROGRESS_WRITE_INTERVAL = 0.5
CANCEL_CHECK_INTERVAL = 1.0


def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime | None) -> datetime | None:
    return value if value is None or value.tzinfo else value.replace(tzinfo=UTC)


def job_dict(db: Session, job: GenerationJob) -> dict:
    download = None
    if job.download_id:
        row = db.get(GeneratedBook, job.download_id)
        if row is not None:
            email = db.scalar(select(User.email).where(User.id == row.created_by_user_id)) if row.created_by_user_id else None
            download = download_dict(row, email)
    total = job.progress_total or 0
    done = min(job.progress_done or 0, total) if total else 0
    return {
        "id": job.id,
        "conference_id": job.conference_id,
        "book_type": job.book_type,
        "status": job.status,
        "progress": {"done": done, "total": total, "percent": round(100 * done / total) if total else 0},
        "cancel_requested": job.cancel_requested,
        "attempts": job.attempts,
        "worker": job.worker,
        "error": job.error,
        "warnings": job.warnings_json or [],
        "options": job.options_json or {},
        "download": download,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


def _active_job(db: Session, conference_id: str, book_type: str) -> GenerationJob | None:
    return db.scalar(
        select(GenerationJob).where(
            GenerationJob.conference_id == conference_id,
            GenerationJob.book_type == book_type,
            GenerationJob.status.in_(ACTIVE),
        )
    )


def _owned_job(db: Session, conference_id: str, job_id: str, university_id: str) -> GenerationJob:
    _require_conference(db, conference_id, university_id)
    job = db.scalar(
        select(GenerationJob).where(
            GenerationJob.id == job_id,
            GenerationJob.conference_id == conference_id,
            GenerationJob.university_id == university_id,
        )
    )
    if job is None:
        raise HTTPException(status_code=404, detail="Generation job not found")
    return job


def _enqueue(db: Session, conference: Conference, book_type: str, options: dict, user_id: str) -> GenerationJob:
    existing = _active_job(db, conference.id, book_type)
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": "This book is already being generated.", "job": job_dict(db, existing)},
        )
    job = GenerationJob(
        university_id=conference.university_id,
        conference_id=conference.id,
        book_type=book_type,
        options_json=options,
        status="queued",
        created_by_user_id=user_id,
    )
    db.add(job)
    try:
        db.commit()
    except IntegrityError:
        # Lost a race with a parallel request: the unique index allowed only one active job.
        db.rollback()
        existing = _active_job(db, conference.id, book_type)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": "This book is already being generated.", "job": job_dict(db, existing) if existing else None},
        ) from None
    db.refresh(job)
    wake_worker()
    return job


# ------------------------------------------------------------------------------------ API


@router.post("/conferences/{conference_id}/books/{book_type}/generation-jobs", status_code=status.HTTP_202_ACCEPTED)
def start_generation(conference_id: str, book_type: str, payload: GenerateRequest, db: DbSession, current: EditMembership) -> dict:
    """Queue a book build. Answers immediately; poll the job for progress and the download."""
    if book_type not in BOOK_TYPES:
        raise HTTPException(status_code=404, detail="Book not found")
    conference = _require_conference(db, conference_id, current.membership.university_id)
    job = _enqueue(db, conference, book_type, payload.model_dump(), current.user.id)
    return job_dict(db, job)


@router.get("/conferences/{conference_id}/generation-jobs")
def list_generation_jobs(conference_id: str, db: DbSession, current: AnyMembership, book_type: str | None = None, limit: int = 10) -> list[dict]:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    query = select(GenerationJob).where(GenerationJob.conference_id == conference_id, GenerationJob.university_id == university_id)
    if book_type:
        query = query.where(GenerationJob.book_type == book_type)
    jobs = db.scalars(query.order_by(GenerationJob.created_at.desc(), GenerationJob.id).limit(max(1, min(limit, 50))))
    return [job_dict(db, job) for job in jobs]


@router.get("/conferences/{conference_id}/generation-jobs/{job_id}")
def get_generation_job(conference_id: str, job_id: str, db: DbSession, current: AnyMembership) -> dict:
    return job_dict(db, _owned_job(db, conference_id, job_id, current.membership.university_id))


@router.post("/conferences/{conference_id}/generation-jobs/{job_id}/cancel")
def cancel_generation_job(conference_id: str, job_id: str, db: DbSession, current: EditMembership) -> dict:
    job = _owned_job(db, conference_id, job_id, current.membership.university_id)
    if job.status == "queued":
        job.status = "cancelled"
        job.finished_at = _now()
    elif job.status == "running":
        job.cancel_requested = True  # the worker stops at the next page; nothing is stored
    else:
        raise HTTPException(status_code=409, detail=f"This job has already {job.status}.")
    db.commit()
    db.refresh(job)
    return job_dict(db, job)


@router.post("/conferences/{conference_id}/generation-jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_generation_job(conference_id: str, job_id: str, db: DbSession, current: EditMembership) -> dict:
    job = _owned_job(db, conference_id, job_id, current.membership.university_id)
    if job.status not in ("failed", "cancelled"):
        raise HTTPException(status_code=409, detail="Only failed or cancelled jobs can be retried.")
    conference = _require_conference(db, conference_id, current.membership.university_id)
    new_job = _enqueue(db, conference, job.book_type, dict(job.options_json or {}), current.user.id)
    return job_dict(db, new_job)


# ------------------------------------------------------------------------------------ worker


def recover_interrupted(db: Session) -> int:
    """Requeue (once) or fail jobs whose worker stopped sending heartbeats. Returns how many changed."""
    cutoff = _now() - timedelta(seconds=get_settings().job_stale_seconds)
    changed = 0
    for job in db.scalars(select(GenerationJob).where(GenerationJob.status == "running")):
        beat = _aware(job.heartbeat_at) or _aware(job.started_at)
        if beat is not None and beat > cutoff:
            continue
        if job.cancel_requested:
            job.status, job.finished_at = "cancelled", _now()
        elif job.attempts < MAX_ATTEMPTS:
            job.status, job.progress_done = "queued", 0
            job.error = "The server restarted during generation; the job was queued again automatically."
        else:
            job.status, job.finished_at = "failed", _now()
            job.error = "Generation was interrupted twice (server restart or out of memory). Try again or contact the administrator."
            from app.observability import alert

            alert("job-interrupted", f"Generation job {job.id} ({job.book_type}) was interrupted twice and has failed.")
        logger.warning("Recovered interrupted generation job %s -> %s", job.id, job.status)
        changed += 1
    if changed:
        db.commit()
    return changed


def claim_next(db: Session) -> GenerationJob | None:
    """Atomically take the oldest queued job. Safe across processes on PostgreSQL."""
    job = db.scalar(
        select(GenerationJob)
        .where(GenerationJob.status == "queued")
        .order_by(GenerationJob.created_at, GenerationJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job is None:
        db.rollback()
        return None
    now = _now()
    job.status = "running"
    job.worker = WORKER_ID
    job.attempts += 1
    job.started_at = now
    job.heartbeat_at = now
    job.progress_done = 0
    job.progress_total = 0
    db.commit()
    return job


def run_job(db: Session, job: GenerationJob) -> None:
    """Build the book for a claimed job and record the outcome. Never raises."""
    conference = db.get(Conference, job.conference_id)
    last_write = 0.0
    last_cancel_check = 0.0

    def progress(done: int, total: int) -> None:
        nonlocal last_write, last_cancel_check
        now = time.monotonic()
        if now - last_cancel_check >= CANCEL_CHECK_INTERVAL:
            last_cancel_check = now
            db.refresh(job, ["cancel_requested"])
            if job.cancel_requested:
                raise GenerationCancelled()
        if done >= total or now - last_write >= PROGRESS_WRITE_INTERVAL:
            last_write = now
            job.progress_done, job.progress_total, job.heartbeat_at = done, total, _now()
            db.commit()

    try:
        if conference is None or not conference.is_active:
            raise GenerationFailed("The conference is no longer available.", 404)
        options = GenerateRequest.model_validate(job.options_json or {})
        row, warnings = build_book(
            db, conference=conference, book_type=job.book_type, options=options, user_id=job.created_by_user_id, progress=progress
        )
        job.status = "succeeded"
        job.download_id = row.id
        job.warnings_json = warnings
        job.error = None
        job.progress_done = job.progress_total = max(job.progress_total, row.page_count)
    except GenerationCancelled:
        db.rollback()
        job.status = "cancelled"
    except GenerationFailed as exc:
        db.rollback()
        job.status, job.error = "failed", exc.message[:500]
    except Exception:  # unexpected: never leave a job stuck in 'running'
        db.rollback()
        logger.exception("Generation job %s failed unexpectedly", job.id)
        from app.observability import alert, errors

        errors.record(kind="GenerationJobError", where=f"job {job.book_type}")
        alert("job-error", f"Generation job {job.id} ({job.book_type}) failed with an unexpected error.")
        job.status, job.error = "failed", "The PDF could not be generated because of an unexpected error. No file was saved."
    job.finished_at = _now()
    job.heartbeat_at = job.finished_at
    db.commit()
    logger.info(
        "generation job finished",
        extra={"job_id": job.id, "book_type": job.book_type, "status": job.status, "attempts": job.attempts},
    )


def process_next(db: Session) -> bool:
    """Run at most one queued job in this session. Returns whether a job was processed."""
    job = claim_next(db)
    if job is None:
        return False
    run_job(db, job)
    return True


def queue_stats(db: Session) -> dict:
    """Counts for health checks and monitoring."""
    from sqlalchemy import func

    counts = dict(db.execute(select(GenerationJob.status, func.count()).group_by(GenerationJob.status)).all())
    oldest = db.scalar(select(func.min(GenerationJob.created_at)).where(GenerationJob.status == "queued"))
    oldest = _aware(oldest)
    return {
        "queued": counts.get("queued", 0),
        "running": counts.get("running", 0),
        "failed": counts.get("failed", 0),
        "oldest_queued_seconds": round((_now() - oldest).total_seconds()) if oldest else 0,
    }


class JobWorker(threading.Thread):
    """One background worker per API process."""

    def __init__(self, session_factory, poll_seconds: float = 1.0) -> None:
        super().__init__(name="generation-job-worker", daemon=True)
        self.session_factory = session_factory
        self.poll_seconds = poll_seconds
        self.stop_event = threading.Event()
        self.wake_event = threading.Event()
        self.last_loop_at: datetime | None = None

    def run(self) -> None:
        logger.info("generation job worker started")
        last_recovery = 0.0
        while not self.stop_event.is_set():
            self.last_loop_at = _now()
            try:
                with self.session_factory() as db:
                    if time.monotonic() - last_recovery > min(30, get_settings().job_stale_seconds / 2):
                        last_recovery = time.monotonic()
                        recover_interrupted(db)
                    slots = _slots()
                    if slots.acquire(timeout=self.poll_seconds):
                        try:
                            worked = process_next(db)
                        finally:
                            slots.release()
                        if worked:
                            continue
            except Exception:  # keep the worker alive (database briefly unavailable, etc.)
                logger.exception("generation job worker loop error")
            self.wake_event.wait(self.poll_seconds)
            self.wake_event.clear()
        logger.info("generation job worker stopped")

    def stop(self) -> None:
        self.stop_event.set()
        self.wake_event.set()


_worker: JobWorker | None = None


def start_worker(session_factory) -> JobWorker | None:
    global _worker
    if not get_settings().job_worker_enabled:
        return None
    if _worker is None or not _worker.is_alive():
        _worker = JobWorker(session_factory)
        _worker.start()
    return _worker


def stop_worker() -> None:
    global _worker
    if _worker is not None:
        _worker.stop()
        _worker.join(timeout=10)
        _worker = None


def wake_worker() -> None:
    if _worker is not None:
        _worker.wake_event.set()


def worker_status() -> dict:
    if not get_settings().job_worker_enabled:
        return {"enabled": False}
    alive = _worker is not None and _worker.is_alive()
    last = _worker.last_loop_at.isoformat() if alive and _worker.last_loop_at else None
    return {"enabled": True, "alive": alive, "last_loop_at": last}
