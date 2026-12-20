"""Background generation jobs: queueing, duplicate prevention, progress, cancel, retry, recovery, roles."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app import generation_jobs as jobs
from app.models import GeneratedBook, GenerationJob, Role
from factories import add_member, auth_headers, create_conference, email_for, login, register_university, university_id_for
from test_book_generation import _poster_book
from test_poster_imports_api import storage  # noqa: F401  (fixture)


def _start(client, token, cid, book="poster", **body):
    return client.post(f"/conferences/{cid}/books/{book}/generation-jobs", headers=auth_headers(token), json=body)


def _job(client, token, cid, job_id):
    return client.get(f"/conferences/{cid}/generation-jobs/{job_id}", headers=auth_headers(token)).json()


def test_job_runs_in_background_and_produces_a_download(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-ok")
    started = _start(client, token, cid)
    assert started.status_code == 202, started.text
    job = started.json()
    assert job["status"] == "queued" and job["download"] is None

    assert jobs.process_next(db) is True
    done = _job(client, token, cid, job["id"])
    assert done["status"] == "succeeded", done
    assert done["progress"]["percent"] == 100 and done["progress"]["total"] == done["download"]["page_count"]
    assert done["attempts"] == 1 and done["finished_at"]
    pdf = client.get(f"/conferences/{cid}/downloads/{done['download']['id']}", headers=auth_headers(token))
    assert pdf.status_code == 200 and pdf.content[:5] == b"%PDF-"
    assert jobs.process_next(db) is False  # queue is empty


def test_a_second_job_for_the_same_book_is_refused_while_one_is_active(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-dup")
    first = _start(client, token, cid).json()
    second = _start(client, token, cid)
    assert second.status_code == 409
    assert second.json()["detail"]["job"]["id"] == first["id"]
    # The database itself refuses a second active job (guards against parallel requests).
    university_id = db.get(GenerationJob, first["id"]).university_id
    db.add(GenerationJob(university_id=university_id, conference_id=cid, book_type="poster", options_json={}, status="queued"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    # A different book of the same conference may run.
    assert _start(client, token, cid, book="research-paper").status_code == 202


def test_cancel_a_queued_job(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-cancel-q")
    job = _start(client, token, cid).json()
    cancelled = client.post(f"/conferences/{cid}/generation-jobs/{job['id']}/cancel", headers=auth_headers(token))
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    assert jobs.process_next(db) is False
    again = client.post(f"/conferences/{cid}/generation-jobs/{job['id']}/cancel", headers=auth_headers(token))
    assert again.status_code == 409


def test_cancel_a_running_job_stores_nothing(client, db, storage, monkeypatch) -> None:
    token, cid = _poster_book(client, db, "job-cancel-r")
    job_id = _start(client, token, cid).json()["id"]
    claimed = jobs.claim_next(db)
    assert claimed is not None and claimed.status == "running"
    assert client.post(f"/conferences/{cid}/generation-jobs/{job_id}/cancel", headers=auth_headers(token)).json()["cancel_requested"]
    monkeypatch.setattr(jobs, "CANCEL_CHECK_INTERVAL", 0)
    jobs.run_job(db, claimed)
    result = _job(client, token, cid, job_id)
    assert result["status"] == "cancelled" and result["download"] is None
    assert db.scalar(select(GeneratedBook.id).where(GeneratedBook.conference_id == cid)) is None


def test_failure_is_reported_and_can_be_retried(client, db, storage) -> None:
    token = register_university(client, "job-fail")
    conference = create_conference(db, university_id=university_id_for(client, token), external_id="job-fail-1")
    job = _start(client, token, conference.id).json()  # no posters yet
    jobs.process_next(db)
    failed = _job(client, token, conference.id, job["id"])
    assert failed["status"] == "failed" and "no posters" in failed["error"].lower()
    retried = client.post(f"/conferences/{conference.id}/generation-jobs/{job['id']}/retry", headers=auth_headers(token))
    assert retried.status_code == 202 and retried.json()["id"] != job["id"] and retried.json()["status"] == "queued"
    jobs.process_next(db)
    ok_token, ok_cid = _poster_book(client, db, "job-ok2")
    done = _start(client, ok_token, ok_cid).json()
    jobs.process_next(db)
    assert client.post(f"/conferences/{ok_cid}/generation-jobs/{done['id']}/retry", headers=auth_headers(ok_token)).status_code == 409


def test_interrupted_job_is_requeued_once_then_failed(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-crash")
    job_id = _start(client, token, cid).json()["id"]
    from app.config import get_settings

    stale = datetime.now(UTC) - timedelta(seconds=get_settings().job_stale_seconds + 5)
    for expected in ("queued", "failed"):
        claimed = jobs.claim_next(db)
        assert claimed is not None and claimed.id == job_id
        claimed.heartbeat_at = stale  # the process "died" mid-build
        db.commit()
        assert jobs.recover_interrupted(db) == 1
        assert db.get(GenerationJob, job_id).status == expected
    assert "interrupted twice" in db.get(GenerationJob, job_id).error


def test_permissions_follow_the_approved_matrix(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-roles")
    university_id = university_id_for(client, token)
    add_member(db, university_id=university_id, slug="job-roles", role=Role.EDITOR, local="editor")
    add_member(db, university_id=university_id, slug="job-roles", role=Role.VIEWER, local="viewer")
    db.commit()
    editor = login(client, email_for("job-roles", "editor"))
    viewer = login(client, email_for("job-roles", "viewer"))
    assert _start(client, viewer, cid).status_code == 403
    job = _start(client, editor, cid)
    assert job.status_code == 202  # editors generate books
    job_id = job.json()["id"]
    assert client.get(f"/conferences/{cid}/generation-jobs", headers=auth_headers(viewer)).status_code == 200
    assert client.post(f"/conferences/{cid}/generation-jobs/{job_id}/cancel", headers=auth_headers(viewer)).status_code == 403
    outsider = register_university(client, "job-outsider")
    assert client.get(f"/conferences/{cid}/generation-jobs/{job_id}", headers=auth_headers(outsider)).status_code == 404


def test_queue_stats_for_monitoring(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "job-stats")
    _start(client, token, cid)
    stats = jobs.queue_stats(db)
    assert stats["queued"] == 1 and stats["running"] == 0 and stats["oldest_queued_seconds"] >= 0
