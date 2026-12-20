"""Generate the Poster Book as a PDF on the server, keep it, and let members download it.

* ``POST /conferences/{id}/books/{poster|research-paper}/generate``  (owner) builds the PDF from the saved
  posters or papers, front matter and formatting template, stores it and records a History entry.
* ``GET  /conferences/{id}/downloads``               lists stored PDFs (any member of the university).
* ``GET  /conferences/{id}/downloads/{download_id}`` downloads one.
* ``DELETE /conferences/{id}/downloads/{download_id}`` removes one (owner).

Files live under ``<PAPER_STORAGE_DIR>/generated/<university id>/``. Only the newest
``GENERATED_KEEP_COUNT`` PDFs per conference and book are kept.
"""

from __future__ import annotations

import logging
import os
import re
import tempfile
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.dependencies import CurrentMembership, DbSession, current_membership, require_roles
from app.formatting_templates import _record as _template_record
from app.front_matter import _record as _front_record
from app.front_matter import legacy_sample_sections
from app.front_matter_storage import FrontMatterAssetStorage
from app.models import AuditEvent, Document, GeneratedBook, Role, User
from app.papers import _require_conference
from app.paper_storage import PaperStorage
from app.poster_book_pdf import BookData, Options, PosterRow, render_poster_book_with_warnings
from app.research_book_pdf import PaperRow, ResearchOptions, render_research_book
from app.poster_imports import _staging
from app.poster_staging import StagingError
from app.schemas import FormattingTemplateSettings, FrontMatterContent, FrontMatterMetadata

logger = logging.getLogger(__name__)
router = APIRouter(tags=["downloads"])
OwnerMembership = Annotated[CurrentMembership, Depends(require_roles(Role.OWNER))]
# Approved permission matrix: owners and editors generate books; only owners delete stored PDFs.
EditMembership = Annotated[CurrentMembership, Depends(require_roles(Role.OWNER, Role.EDITOR))]
AnyMembership = Annotated[CurrentMembership, Depends(current_membership)]
BOOK_TYPES = {"poster", "research-paper"}
_generation_slots: threading.BoundedSemaphore | None = None
_slots_guard = threading.Lock()


def _slots() -> threading.BoundedSemaphore:
    global _generation_slots
    with _slots_guard:
        if _generation_slots is None:
            _generation_slots = threading.BoundedSemaphore(get_settings().generate_max_concurrent)
        return _generation_slots


class GenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    include_front_matter: bool = True
    include_covers: bool = True
    stamp_page_numbers: bool = False  # research book only: print the book page number on original PDF pages


def _root() -> Path:
    return Path(get_settings().paper_storage_dir).resolve()


def _file_path(row: GeneratedBook) -> Path:
    root = _root()
    path = (root / row.storage_key).resolve()
    if root not in path.parents:  # never serve or delete anything outside the storage folder
        raise HTTPException(status_code=404, detail="Download not found")
    return path


def _dict(row: GeneratedBook, email: str | None = None) -> dict:
    return {
        "id": row.id,
        "book_type": row.book_type,
        "filename": row.filename,
        "size_bytes": row.size_bytes,
        "page_count": row.page_count,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "created_by": email,
        "options": row.options_json or {},
    }


def _slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()[:60] or "book"


def _rows(db: Session, conference_id: str, university_id: str, book_type: str | None = None):
    query = select(GeneratedBook, User.email).outerjoin(User, User.id == GeneratedBook.created_by_user_id).where(
        GeneratedBook.conference_id == conference_id, GeneratedBook.university_id == university_id
    )
    if book_type:
        query = query.where(GeneratedBook.book_type == book_type)
    return db.execute(query.order_by(GeneratedBook.created_at.desc(), GeneratedBook.id)).all()


def _poster_rows(db: Session, conference_id: str, university_id: str) -> list[PosterRow]:
    settings = get_settings()
    posters = list(
        db.scalars(
            select(Document)
            .where(Document.conference_id == conference_id, Document.university_id == university_id, Document.kind == "poster")
            .order_by(Document.book_position, Document.id)
        )
    )
    if not posters:
        raise HTTPException(status_code=409, detail="This Poster Book has no posters to generate.")
    if len(posters) > settings.generate_max_posters:
        raise HTTPException(status_code=413, detail=f"A book can contain at most {settings.generate_max_posters} posters.")
    staging = _staging()
    rows: list[PosterRow] = []
    missing: list[str] = []
    for poster in posters:
        meta = poster.reviewed_metadata or {}
        try:
            path = staging.final_path(poster.storage_key)
        except StagingError:
            path = None
        if path is None or not path.is_file():
            missing.append(str(meta.get("title") or poster.original_filename))
            continue
        number = meta.get("page")
        rows.append(
            PosterRow(
                title=str(meta.get("title") or ""),
                authors=str(meta.get("authors") or ""),
                department=str(meta.get("department") or ""),
                abstract=str(meta.get("abstract") or ""),
                number=int(number) if isinstance(number, int) else None,
                image_path=path,
            )
        )
    if missing:
        shown = ", ".join(missing[:5]) + (" and more" if len(missing) > 5 else "")
        raise HTTPException(status_code=409, detail=f"{len(missing)} poster image file(s) are missing from storage: {shown}. Nothing was generated.")
    return rows


def _paper_rows(db: Session, book_id: str, conference_id: str, university_id: str) -> list[PaperRow]:
    settings = get_settings()
    papers = list(
        db.scalars(
            select(Document)
            .where(
                Document.book_id == book_id,
                Document.conference_id == conference_id,
                Document.university_id == university_id,
                Document.kind == "research_paper",
            )
            .order_by(Document.book_position, Document.created_at, Document.id)
        )
    )
    if not papers:
        raise HTTPException(status_code=409, detail="This Research Paper Book has no papers to generate.")
    if len(papers) > settings.generate_max_papers:
        raise HTTPException(status_code=413, detail=f"A book can contain at most {settings.generate_max_papers} papers.")
    storage = PaperStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)
    rows: list[PaperRow] = []
    missing: list[str] = []
    for paper in papers:
        reviewed = paper.reviewed_metadata or {}
        extracted = paper.extracted_metadata or {}

        def pick(key: str, default=None):
            return reviewed.get(key) or extracted.get(key) or default

        title = str(pick("title", "") or Path(paper.original_filename).stem)
        try:
            path = storage.path_for(paper.storage_key)
        except (ValueError, OSError):
            path = None
        if path is None or not path.is_file():
            missing.append(title)
            continue
        is_pdf = paper.content_type == "application/pdf"
        body = extracted.get("body_text") or reviewed.get("body_text") or reviewed.get("abstract") or extracted.get("abstract") or ""
        rows.append(
            PaperRow(
                title=title,
                authors=[str(a) for a in (pick("authors", []) or [])],
                affiliations=[str(a) for a in (pick("affiliations", []) or [])],
                body=str(body),
                truncated=bool(reviewed.get("body_truncated") or extracted.get("body_truncated")),
                pdf_path=path if is_pdf else None,
            )
        )
    if missing:
        shown = ", ".join(missing[:5]) + (" and more" if len(missing) > 5 else "")
        raise HTTPException(status_code=409, detail=f"{len(missing)} paper file(s) are missing from storage: {shown}. Nothing was generated.")
    return rows


class GenerationFailed(Exception):
    """A book could not be generated; *message* is safe to show to the user."""

    def __init__(self, message: str, status_code: int = 500) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def build_book(
    db: Session,
    *,
    conference,
    book_type: str,
    options: GenerateRequest,
    user_id: str | None,
    progress=None,
) -> tuple[GeneratedBook, list[str]]:
    """Render the book, store the PDF, record it (and the audit event) and prune old files.

    Shared by the immediate endpoint and the background job worker. *progress(done, total)* is
    passed to the renderer and may raise to cancel; nothing is stored in that case.
    Raises GenerationFailed with a user-facing message.
    """
    settings = get_settings()
    university_id = conference.university_id
    conference_id = conference.id
    try:
        front_record = _front_record(db, conference, book_type, user_id)
        template_record = _template_record(db, conference, book_type, user_id)
        posters = _poster_rows(db, conference_id, university_id) if book_type == "poster" else []
        papers = _paper_rows(db, template_record.book_id, conference_id, university_id) if book_type == "research-paper" else []
    except HTTPException as exc:  # no posters/papers, too many, or missing files
        raise GenerationFailed(str(exc.detail), exc.status_code) from exc

    meta = FrontMatterMetadata.model_validate(front_record.metadata_json).model_dump()
    front = FrontMatterContent.model_validate(front_record.content_json).model_dump()
    template = FormattingTemplateSettings.model_validate(template_record.settings_json)

    assets = FrontMatterAssetStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)

    def asset_path(asset_id: str | None, kind: str) -> Path | None:
        if not asset_id:
            return None
        asset = db.scalar(select(Document).where(Document.id == asset_id, Document.book_id == template_record.book_id, Document.kind == kind))
        if asset is None:
            return None
        try:
            path = assets.path_for(asset.storage_key)
        except ValueError:
            return None
        return path if path.is_file() else None

    logos = {
        position: path
        for position, asset_id in (
            ("left", template.header_left_logo_asset_id),
            ("center", template.header_center_logo_asset_id),
            ("right", template.header_right_logo_asset_id),
        )
        if (path := asset_path(asset_id, "formatting_template_header_logo")) is not None
    }
    committee_image = None
    if front.get("committee_image_enabled"):
        for item in front_record.assets:
            if item.section == "committee" and item.kind == "optional_image":
                try:
                    candidate = assets.path_for(item.storage_key)
                except ValueError:
                    candidate = None
                committee_image = candidate if candidate is not None and candidate.is_file() else None
                break
    source = conference.source_payload if isinstance(conference.source_payload, dict) else {}
    data = BookData(
        conference_title=conference.title,
        conference_year=conference.year,
        conference_org=str(source.get("organization") or source.get("organization_name") or ""),
        meta=meta,
        front=front,
        template=template.model_dump(),
        posters=posters,
        cover_image=asset_path(template.cover_image_id, "formatting_template_cover"),
        logos=logos,
        committee_image=committee_image,
    )
    # The renderer only reads; end the read transaction so a long render holds no database locks.
    db.commit()
    try:
        if book_type == "poster":
            pdf, page_count, warnings = render_poster_book_with_warnings(
                data, Options(include_front_matter=options.include_front_matter, include_covers=options.include_covers), progress=progress
            )
        else:
            pdf, page_count, warnings = render_research_book(
                data,
                papers,
                ResearchOptions(
                    include_front_matter=options.include_front_matter,
                    include_covers=options.include_covers,
                    stamp_page_numbers=options.stamp_page_numbers,
                ),
                progress=progress,
            )
    except GenerationCancelled:
        raise
    except Exception as exc:  # the renderer reads user-supplied files, so any failure is reported plainly
        logger.exception("%s PDF generation failed for conference %s", book_type, conference_id)
        raise GenerationFailed("The PDF could not be generated. No file was saved.") from exc

    if options.include_front_matter:
        sample_sections = legacy_sample_sections(meta, front)
        if sample_sections:
            warnings.insert(
                0,
                "The front matter still contains the sample text that older versions filled in automatically "
                f"({', '.join(sample_sections)}). Review and correct it under Front matter before printing.",
            )
    count = len(posters) or len(papers)
    row = GeneratedBook(
        university_id=university_id,
        conference_id=conference_id,
        book_type=book_type,
        filename=f"{_slug(conference.title)}-{'poster-book' if book_type == 'poster' else 'proceedings'}-{datetime.now(UTC):%Y%m%d-%H%M}.pdf",
        storage_key="pending",
        size_bytes=len(pdf),
        page_count=page_count,
        created_at=datetime.now(UTC),
        options_json={
            "include_front_matter": options.include_front_matter,
            "include_covers": options.include_covers,
            "stamp_page_numbers": options.stamp_page_numbers,
            "posters" if book_type == "poster" else "papers": count,
        },
        created_by_user_id=user_id,
    )
    db.add(row)
    db.flush()  # assigns the id used in the file name
    row.storage_key = f"generated/{university_id}/{row.id}.pdf"
    path = _file_path(row)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(pdf)
        os.replace(tmp_name, path)
    except OSError as exc:
        Path(tmp_name).unlink(missing_ok=True)
        db.rollback()
        logger.exception("Could not store generated PDF")
        raise GenerationFailed("The PDF was generated but could not be stored.") from exc

    db.add(
        AuditEvent(
            university_id=university_id,
            actor_user_id=user_id,
            action="generate_book",
            entity_type="conference",
            entity_id=conference_id,
            details={"book_type": book_type, "pages": page_count, "download_id": row.id, "size_bytes": len(pdf)},
        )
    )
    # Keep only the newest few files per conference and book.
    # Files are removed only after the commit succeeds: deleting first would leave download records
    # pointing at missing files if the commit failed.
    stale_files: list[Path] = []
    for old, _ in _rows(db, conference_id, university_id, book_type)[settings.generated_keep_count :]:
        try:
            stale_files.append(_file_path(old))
        except HTTPException:
            pass
        db.delete(old)
    db.commit()
    for stale in stale_files:
        try:
            stale.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove superseded PDF %s", stale)
    return row, warnings


class GenerationCancelled(Exception):
    """Raised from a progress callback to stop rendering; nothing is stored."""


@router.post("/conferences/{conference_id}/books/{book_type}/generate", status_code=status.HTTP_201_CREATED)
def generate_book(conference_id: str, book_type: str, payload: GenerateRequest, db: DbSession, current: EditMembership) -> dict:
    """Generate immediately and wait for the result (kept for compatibility; the web app uses generation jobs)."""
    if book_type not in BOOK_TYPES:
        raise HTTPException(status_code=404, detail="Book not found")
    settings = get_settings()
    conference = _require_conference(db, conference_id, current.membership.university_id)
    slots = _slots()
    if not slots.acquire(timeout=settings.generate_wait_seconds):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Another book is being generated right now. Try again in a minute.",
            headers={"Retry-After": "30"},
        )
    try:
        row, warnings = build_book(db, conference=conference, book_type=book_type, options=payload, user_id=current.user.id)
    except GenerationFailed as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    finally:
        slots.release()
    return {**_dict(row, current.user.email), "warnings": warnings}


@router.get("/conferences/{conference_id}/downloads")
def list_downloads(conference_id: str, db: DbSession, current: AnyMembership, book_type: str | None = None) -> list[dict]:
    university_id = current.membership.university_id
    _require_conference(db, conference_id, university_id)
    return [_dict(row, email) for row, email in _rows(db, conference_id, university_id, book_type)]


def _owned(db: Session, conference_id: str, download_id: str, university_id: str) -> GeneratedBook:
    _require_conference(db, conference_id, university_id)
    row = db.scalar(
        select(GeneratedBook).where(
            GeneratedBook.id == download_id,
            GeneratedBook.conference_id == conference_id,
            GeneratedBook.university_id == university_id,
        )
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Download not found")
    return row


@router.get("/conferences/{conference_id}/downloads/{download_id}")
def download(conference_id: str, download_id: str, db: DbSession, current: AnyMembership) -> FileResponse:
    row = _owned(db, conference_id, download_id, current.membership.university_id)
    path = _file_path(row)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The file is no longer available.")
    return FileResponse(path, media_type="application/pdf", filename=row.filename, headers={"X-Content-Type-Options": "nosniff"})


@router.delete(
    "/conferences/{conference_id}/downloads/{download_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def delete_download(conference_id: str, download_id: str, db: DbSession, current: OwnerMembership) -> None:
    row = _owned(db, conference_id, download_id, current.membership.university_id)
    _file_path(row).unlink(missing_ok=True)
    db.delete(row)
    db.commit()
