"""Owner-only poster import: stage images, stage CSV, validate, then commit all-or-nothing.

Nothing is written to the database or to final storage until ``commit`` and only when the whole
import validates. If the conference already has posters the import stops with 409: it never
appends, replaces or deletes automatically.
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.permissions import AnyMembership, EditMembership, OwnerMembership  # approved permission matrix
from app.config import get_settings
from app.dependencies import CurrentMembership, DbSession, current_membership, require_roles
from app.front_matter import _book
from app.models import AuditEvent, Conference, Document, Role
from app.papers import _require_conference
from app.poster_import import MAX_CSV_BYTES, MAX_FIELD_LENGTH, MAX_PAGE, validate_poster_import
from app.poster_staging import PosterStaging, StagingError

logger = logging.getLogger(__name__)
router = APIRouter(tags=["poster import"])
CONTENT_TYPES = {"png": "image/png", "jpg": "image/jpeg"}
EXISTING_MESSAGE = (
    "This conference already has posters. Poster import never appends to, replaces or deletes "
    "existing posters; nothing was changed."
)


def _staging() -> PosterStaging:
    return PosterStaging(get_settings().paper_storage_dir)


def _poster_count(db: Session, conference_id: str, university_id: str) -> int:
    return db.scalar(
        select(func.count()).select_from(Document).where(
            Document.conference_id == conference_id,
            Document.university_id == university_id,
            Document.kind == "poster",
        )
    ) or 0


def _refuse_if_posters(db: Session, conference_id: str, university_id: str) -> None:
    if _poster_count(db, conference_id, university_id):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=EXISTING_MESSAGE)


def _manifest(staging: PosterStaging, batch_id: str, current: CurrentMembership, conference_id: str) -> dict:
    try:
        return staging.manifest(batch_id, current.membership.university_id, conference_id)
    except StagingError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


def _state(staging: PosterStaging, batch_id: str, manifest: dict) -> dict:
    images = [
        {"name": name, "size": item["size"], "width": item["width"], "height": item["height"]}
        for name, item in sorted(manifest["images"].items())
    ]
    data = staging.read_csv(batch_id, manifest)
    report = validate_poster_import(data, staging.image_names(manifest)).as_dict() if data is not None else None
    return {"batch_id": batch_id, "images": images, "csv_uploaded": data is not None, "report": report}


@router.post("/conferences/{conference_id}/poster-imports", status_code=status.HTTP_201_CREATED)
def create_batch(conference_id: str, db: DbSession, current: EditMembership) -> dict:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    _refuse_if_posters(db, conference_id, university_id)
    try:
        batch_id = _staging().create_batch(university_id, conference_id)
    except OSError as exc:
        logger.exception("Could not create poster staging batch")
        raise HTTPException(status_code=500, detail="Import staging is unavailable.") from exc
    return {"batch_id": batch_id}


@router.get("/conferences/{conference_id}/poster-imports/{batch_id}")
def batch_status(conference_id: str, batch_id: str, db: DbSession, current: EditMembership) -> dict:
    _require_conference(db, conference_id, current.membership.university_id)
    staging = _staging()
    return _state(staging, batch_id, _manifest(staging, batch_id, current, conference_id))


@router.post("/conferences/{conference_id}/poster-imports/{batch_id}/images")
def upload_images(
    conference_id: str,
    batch_id: str,
    db: DbSession,
    current: EditMembership,
    files: Annotated[list[UploadFile], File()],
) -> dict:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    _refuse_if_posters(db, conference_id, university_id)
    staging = _staging()
    _manifest(staging, batch_id, current, conference_id)
    accepted: list[str] = []
    rejected: list[dict] = []
    for upload in files:
        try:
            staging.add_image(batch_id, university_id, conference_id, upload.filename, upload.file)
            accepted.append(upload.filename or "")
        except StagingError as exc:
            rejected.append({"name": upload.filename or "", "reason": str(exc)})
        except OSError:
            logger.exception("Could not stage poster image")
            rejected.append({"name": upload.filename or "", "reason": "Could not be stored; try again"})
    state = _state(staging, batch_id, _manifest(staging, batch_id, current, conference_id))
    state["accepted_files"] = accepted
    state["rejected_files"] = rejected
    return state


@router.post("/conferences/{conference_id}/poster-imports/{batch_id}/csv")
def upload_csv(
    conference_id: str,
    batch_id: str,
    db: DbSession,
    current: EditMembership,
    file: Annotated[UploadFile, File()],
) -> dict:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    _refuse_if_posters(db, conference_id, university_id)
    staging = _staging()
    _manifest(staging, batch_id, current, conference_id)
    data = file.file.read(MAX_CSV_BYTES + 1)
    if len(data) > MAX_CSV_BYTES:
        raise HTTPException(status_code=422, detail="CSV file is too large.")
    try:
        staging.set_csv(batch_id, university_id, conference_id, data)
    except (StagingError, OSError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return _state(staging, batch_id, _manifest(staging, batch_id, current, conference_id))


@router.delete(
    "/conferences/{conference_id}/poster-imports/{batch_id}",
    status_code=204,
    response_model=None,
)
def discard_batch(conference_id: str, batch_id: str, db: DbSession, current: EditMembership) -> None:
    _require_conference(db, conference_id, current.membership.university_id)
    staging = _staging()
    _manifest(staging, batch_id, current, conference_id)
    staging.discard(batch_id)


@router.post("/conferences/{conference_id}/poster-imports/{batch_id}/commit", status_code=201)
def commit_import(conference_id: str, batch_id: str, db: DbSession, current: EditMembership) -> dict:
    university_id = current.membership.university_id
    conference = _require_conference(db, conference_id, university_id)
    staging = _staging()
    manifest = _manifest(staging, batch_id, current, conference_id)
    data = staging.read_csv(batch_id, manifest)
    if data is None:
        raise HTTPException(status_code=422, detail="Upload the poster CSV before importing.")
    report = validate_poster_import(data, staging.image_names(manifest))
    if not report.can_import:
        raise HTTPException(
            status_code=422,
            detail={"message": "The import has problems; nothing was imported.", "report": report.as_dict()},
        )

    # Serialise concurrent commits for this conference (no-op on SQLite), then re-check.
    db.scalar(select(Conference.id).where(Conference.id == conference.id).with_for_update())
    _refuse_if_posters(db, conference_id, university_id)

    rows = report.valid_rows
    try:
        keys = staging.promote(batch_id, manifest, [row.filename for row in rows])
    except (OSError, StagingError) as exc:
        logger.exception("Could not move staged poster images")
        raise HTTPException(status_code=500, detail="Images could not be stored; nothing was imported.") from exc
    try:
        book = _book(db, conference, "poster", current.user.id)
        for position, row in enumerate(rows, start=1):
            item = manifest["images"][row.filename]
            db.add(
                Document(
                    university_id=university_id,
                    conference_id=conference_id,
                    book_id=book.id,
                    book_position=position,
                    kind="poster",
                    original_filename=row.filename,
                    storage_key=keys[row.filename],
                    content_type=CONTENT_TYPES[item["ext"]],
                    sha256=item["sha256"],
                    file_size=item["size"],
                    processing_status="imported",
                    reviewed_metadata={
                        "title": row.title,
                        "authors": row.authors,
                        "filename": row.filename,
                        "page": row.page,
                        "abstract": row.abstract,
                        "department": row.department,
                    },
                    created_by_user_id=current.user.id,
                )
            )
        db.add(
            AuditEvent(
                university_id=university_id,
                actor_user_id=current.user.id,
                action="poster_import.commit",
                entity_type="conference",
                entity_id=conference_id,
                details={"posters": len(rows)},
            )
        )
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        staging.undo_promote()
        logger.exception("Poster import failed; rolled back")
        raise HTTPException(status_code=500, detail="The import failed; nothing was imported.") from exc
    except BaseException:
        db.rollback()
        staging.undo_promote()
        raise
    staging.discard(batch_id)
    summary = report.summary()
    summary["posters_created"] = len(rows)
    return {"summary": summary, "warnings": [w.as_dict() for w in report.warnings]}


def _poster_dict(document: Document) -> dict:
    meta = document.reviewed_metadata or {}
    return {
        "id": document.id,
        "position": document.book_position,
        "title": meta.get("title", ""),
        "authors": meta.get("authors", ""),
        "filename": document.original_filename,
        "page": meta.get("page"),
        "abstract": meta.get("abstract", ""),
        "department": meta.get("department", ""),
    }


@router.get("/conferences/{conference_id}/posters")
def list_posters(conference_id: str, db: DbSession, current: AnyMembership) -> list[dict]:
    _require_conference(db, conference_id, current.membership.university_id)
    posters = db.scalars(
        select(Document)
        .where(
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "poster",
        )
        .order_by(Document.book_position, Document.id)
    )
    return [_poster_dict(poster) for poster in posters]


@router.get("/conferences/{conference_id}/posters/{poster_id}/image")
def poster_image(conference_id: str, poster_id: str, db: DbSession, current: AnyMembership) -> FileResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    poster = db.scalar(
        select(Document).where(
            Document.id == poster_id,
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "poster",
        )
    )
    if poster is None:
        raise HTTPException(status_code=404, detail="Poster not found")
    try:
        path = _staging().final_path(poster.storage_key)
    except StagingError as exc:
        raise HTTPException(status_code=404, detail="Poster image unavailable") from exc
    if not path.exists():
        raise HTTPException(status_code=404, detail="Poster image unavailable")
    return FileResponse(path, media_type=poster.content_type)


@router.delete(
    "/conferences/{conference_id}/posters/{poster_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def delete_poster(conference_id: str, poster_id: str, db: DbSession, current: OwnerMembership) -> None:
    _require_conference(db, conference_id, current.membership.university_id)
    poster = db.scalar(
        select(Document).where(
            Document.id == poster_id,
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "poster",
        )
    )
    if poster is None:
        raise HTTPException(status_code=404, detail="Poster not found")
    storage_key = poster.storage_key
    title = (poster.reviewed_metadata or {}).get("title") or poster.original_filename
    db.delete(poster)
    db.add(
        AuditEvent(
            university_id=current.membership.university_id,
            actor_user_id=current.user.id,
            action="poster.delete",
            entity_type="conference",
            entity_id=conference_id,
            details={"book_type": "poster", "title": str(title)[:200]},
        )
    )
    db.commit()
    # The file goes only after the record is gone: a failed commit must not leave a poster
    # whose image has already been deleted.
    _remove_poster_files([storage_key])


def _remove_poster_files(storage_keys: list[str]) -> None:
    staging = _staging()
    for key in storage_keys:
        try:
            staging.final_path(key).unlink(missing_ok=True)
        except (OSError, StagingError):
            logger.exception("Poster record removed, but its image file %s could not be deleted", key)


@router.delete(
    "/conferences/{conference_id}/posters",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def clear_all_posters(conference_id: str, db: DbSession, current: OwnerMembership) -> None:
    _require_conference(db, conference_id, current.membership.university_id)
    posters = list(db.scalars(
        select(Document).where(
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "poster",
        )
    ))
    storage_keys = [poster.storage_key for poster in posters]
    for poster in posters:
        db.delete(poster)
    if posters:
        db.add(
            AuditEvent(
                university_id=current.membership.university_id,
                actor_user_id=current.user.id,
                action="poster.clear",
                entity_type="conference",
                entity_id=conference_id,
                details={"book_type": "poster", "posters": len(posters)},
            )
        )
    db.commit()
    _remove_poster_files(storage_keys)


# ---------------------------------------------------------------- editing and ordering


class PosterUpdate(BaseModel):
    """Fields of one poster that may be changed. Only the fields sent are touched; ``page: null`` clears the number."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    authors: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    department: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    abstract: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    page: int | None = Field(default=None, ge=1, le=MAX_PAGE)

    @field_validator("title", "authors", "department", "abstract")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None


class PosterOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    poster_ids: list[str] = Field(min_length=1, max_length=5000)


def _owned_poster(db: Session, conference_id: str, poster_id: str, university_id: str) -> Document:
    poster = db.scalar(
        select(Document).where(
            Document.id == poster_id,
            Document.conference_id == conference_id,
            Document.university_id == university_id,
            Document.kind == "poster",
        )
    )
    if poster is None:
        raise HTTPException(status_code=404, detail="Poster not found")
    return poster


@router.patch("/conferences/{conference_id}/posters/{poster_id}")
def update_poster(conference_id: str, poster_id: str, payload: PosterUpdate, db: DbSession, current: EditMembership) -> dict:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    poster = _owned_poster(db, conference_id, poster_id, university_id)
    sent = payload.model_fields_set
    if not sent:
        raise HTTPException(status_code=422, detail="Send at least one field to change.")
    for required in ("title", "authors"):
        if required in sent and not getattr(payload, required):
            raise HTTPException(status_code=422, detail=f"The {required} cannot be empty.")
    # Build a new dict so the JSON column is saved even on databases that do not track in-place changes.
    meta = dict(poster.reviewed_metadata or {})
    changed: list[str] = []
    for field in ("title", "authors", "department", "abstract", "page"):
        if field in sent:
            value = getattr(payload, field)
            if meta.get(field) != value:
                meta[field] = value
                changed.append(field)
    if changed:
        poster.reviewed_metadata = meta
        db.add(
            AuditEvent(
                university_id=university_id,
                actor_user_id=current.user.id,
                action="poster.update",
                entity_type="conference",
                entity_id=conference_id,
                details={"book_type": "poster", "poster_id": poster.id, "fields": changed},
            )
        )
        db.commit()
    return _poster_dict(poster)


@router.put("/conferences/{conference_id}/posters/order")
def reorder_posters(conference_id: str, payload: PosterOrder, db: DbSession, current: EditMembership) -> list[dict]:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    posters = list(
        db.scalars(
            select(Document).where(
                Document.conference_id == conference_id,
                Document.university_id == university_id,
                Document.kind == "poster",
            )
        )
    )
    by_id = {poster.id: poster for poster in posters}
    if len(payload.poster_ids) != len(set(payload.poster_ids)) or set(payload.poster_ids) != set(by_id):
        raise HTTPException(status_code=422, detail="The list must contain every poster of this conference exactly once.")
    moved = 0
    for position, poster_id in enumerate(payload.poster_ids, start=1):
        if by_id[poster_id].book_position != position:
            by_id[poster_id].book_position = position
            moved += 1
    if moved:
        db.add(
            AuditEvent(
                university_id=university_id,
                actor_user_id=current.user.id,
                action="poster.reorder",
                entity_type="conference",
                entity_id=conference_id,
                details={"book_type": "poster", "posters": len(posters)},
            )
        )
        db.commit()
    return [_poster_dict(by_id[poster_id]) for poster_id in payload.poster_ids]
