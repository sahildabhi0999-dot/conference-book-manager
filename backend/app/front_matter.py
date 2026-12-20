"""University front matter endpoints."""

from datetime import datetime, timezone
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.permissions import AnyMembership, EditMembership, OwnerMembership  # approved permission matrix
from app.dependencies import CurrentMembership, DbSession, current_membership, require_roles
from app.config import get_settings
from app.front_matter_import import extract_front_matter_docx, map_section
from app.front_matter_storage import FrontMatterAssetStorage
from app.models import AuditEvent, Book, Conference, Document, FrontMatterAsset, FrontMatterRecord, Role
from app.paper_storage import PaperStorage, PaperUploadError
from app.schemas import (
    FrontMatterContent,
    FrontMatterAssetResponse,
    FrontMatterImportResponse,
    FrontMatterCover,
    FrontMatterMetadata,
    FrontMatterPayload,
    FrontMatterResponse,
    FrontMatterText,
    FrontMatterTitle,
    FrontMatterToc,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["front matter"])

VALID_BOOK_TYPES = {"research-paper", "poster"}
VALID_SECTIONS = {"cover", "title", "committee", "preface"}

# Earlier versions seeded every new book with invented sample text (a fictional institute in
# Pune, named committee members and a sample preface). New books now start from the
# conference's own data only. These fragments identify that sample text in books created
# before the change, so book generation can warn instead of silently printing it.
LEGACY_SAMPLE_MARKERS = (
    "Computing now sits underneath almost every discipline represented in this volume",
    "We are grateful to the authors for working within a strict one-page format",
    "Prof. Leena Deshpande",
    "Dr. Alvaro Mendes",
)


def legacy_sample_sections(meta: dict, content: dict) -> list[str]:
    """Names of front-matter sections that still contain the old sample text."""
    found: list[str] = []
    for name, value in (("book details", meta), ("cover", content.get("cover")), ("title page", content.get("title")),
                        ("organizing committee", content.get("org")), ("programme committee", content.get("tpc")),
                        ("preface", content.get("preface"))):
        text = repr(value)
        if any(marker in text for marker in LEGACY_SAMPLE_MARKERS):
            found.append(name)
    return found


def _require_conference(db: Session, conference_id: str, university_id: str) -> Conference:
    conference = db.scalar(
        select(Conference).where(
            Conference.id == conference_id,
            Conference.university_id == university_id,
            Conference.is_active.is_(True),
        )
    )
    if conference is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conference not found")
    return conference


def _source_value(source_payload: dict, *keys: str) -> str | None:
    if not isinstance(source_payload, dict):
        return None
    normalized = {key.casefold(): value for key, value in source_payload.items() if isinstance(key, str)}
    for key in keys:
        value = normalized.get(key.casefold())
        if isinstance(value, (str, int, float)) and not isinstance(value, bool):
            text = str(value).strip()
            if text:
                return text
    return None


def _default_front_matter(conference: Conference) -> FrontMatterResponse:
    """Initial front matter for a new book, built only from the conference record.

    Anything the conference record does not provide is left empty for the editors to fill
    in; nothing is invented. Empty committee and preface sections are left out of the book.
    """
    source_payload = conference.source_payload if isinstance(conference.source_payload, dict) else {}
    org = _source_value(source_payload, "organization", "organization_name", "institution", "institution_name", "org") or ""
    venue = _source_value(source_payload, "location", "venue") or ""
    date_val = _source_value(source_payload, "dates", "date_range", "conference_dates") or ""

    meta = FrontMatterMetadata(
        name=conference.title,
        yearEd=str(conference.year),
        isbn="",
        publisher=org,
        venue=venue,
        date=date_val,
        editors="",
    )

    fm = FrontMatterContent(
        cover=FrontMatterCover(
            title=conference.title,
            year=str(conference.year),
            org=org,
        ),
        title=FrontMatterTitle(
            pre="Proceedings of the",
            title=conference.title,
            year=str(conference.year),
            by="",
            org="\n".join(part for part in (org, venue) if part),
        ),
        org=FrontMatterText(text=""),
        tpc=FrontMatterText(text=""),
        preface=FrontMatterText(text=""),
        toc=FrontMatterToc(heading="Contents", ovr={}),
    )

    return FrontMatterResponse(meta=meta, fm=fm, updated_at=None)


def _storage() -> PaperStorage:
    settings = get_settings()
    return PaperStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)


def _asset_storage() -> FrontMatterAssetStorage:
    settings = get_settings()
    return FrontMatterAssetStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)


def _book(db: Session, conference: Conference, book_type: str, user_id: str) -> Book:
    if book_type not in VALID_BOOK_TYPES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Book not found")
    statement = select(Book).where(Book.conference_id == conference.id, Book.kind == book_type, Book.version == 1)
    book = db.scalar(statement)
    if book is None:
        book = insert_or_reuse(
            db,
            Book(conference_id=conference.id, kind=book_type, version=1, status="draft", created_by_user_id=user_id),
            statement,
        )
    return book


def insert_or_reuse(db: Session, new_row, existing_statement):
    """Insert *new_row*; if a request running at the same time already inserted the same unique
    row (two people opening a new book at once), return that row instead of failing with 500.

    The insert runs in a savepoint so a lost race does not roll back the caller's other work.
    """
    try:
        with db.begin_nested():
            db.add(new_row)
        return new_row
    except IntegrityError:
        existing = db.scalar(existing_statement)
        if existing is None:
            raise
        return existing


def _asset_response(asset: FrontMatterAsset) -> FrontMatterAssetResponse:
    return FrontMatterAssetResponse(id=asset.id, section=asset.section, position=asset.position, kind=asset.kind, original_filename=asset.original_filename, content_type=asset.content_type)


def _record_response(record: FrontMatterRecord) -> FrontMatterResponse:
    return FrontMatterResponse(
        meta=FrontMatterMetadata.model_validate(record.metadata_json),
        fm=FrontMatterContent.model_validate(record.content_json),
        updated_at=record.updated_at,
        assets=[_asset_response(asset) for asset in sorted(record.assets, key=lambda value: (value.section, value.position))],
    )


def _record(db: Session, conference: Conference, book_type: str, user_id: str) -> FrontMatterRecord:
    book = _book(db, conference, book_type, user_id)
    record = db.scalar(select(FrontMatterRecord).where(FrontMatterRecord.book_id == book.id))
    if record is not None:
        return record
    # Legacy payload is copied exactly once. It is deliberately never changed or removed.
    source = conference.source_payload if isinstance(conference.source_payload, dict) else {}
    legacy = source.get("front_matter")
    if isinstance(legacy, dict):
        try:
            initial = FrontMatterResponse.model_validate(legacy)
        except Exception:
            initial = _default_front_matter(conference)
    else:
        initial = _default_front_matter(conference)
    record = FrontMatterRecord(
        conference_id=conference.id, book_id=book.id,
        metadata_json=initial.meta.model_dump(mode="json"), content_json=initial.fm.model_dump(mode="json"),
        created_by_user_id=user_id, updated_by_user_id=user_id,
    )
    return insert_or_reuse(db, record, select(FrontMatterRecord).where(FrontMatterRecord.book_id == book.id))


@router.get(
    "/conferences/{conference_id}/front-matter",
    response_model=FrontMatterResponse,
)
def get_front_matter(
    conference_id: str,
    db: DbSession,
    current: CurrentMembership = Depends(current_membership),
    book_type: str = "research-paper",
) -> FrontMatterResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    db.commit()
    db.refresh(record)
    return _record_response(record)


@router.put(
    "/conferences/{conference_id}/front-matter",
    response_model=FrontMatterResponse,
)
def save_front_matter(
    conference_id: str,
    payload: FrontMatterPayload,
    db: DbSession,
    current: EditMembership,
    book_type: str = "research-paper",
) -> FrontMatterResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    now = datetime.now(timezone.utc)
    record = _record(db, conference, book_type, current.user.id)
    record.metadata_json = payload.meta.model_dump(mode="json")
    record.content_json = payload.fm.model_dump(mode="json")
    record.updated_by_user_id = current.user.id

    audit = AuditEvent(
        university_id=current.membership.university_id,
        actor_user_id=current.user.id,
        action="update_front_matter",
        entity_type="conference",
        entity_id=conference.id,
        details={
            "conference_id": conference.id,
            "title": payload.meta.name or conference.title,
            "updated_at": now.isoformat(),
        },
    )
    db.add(audit)

    try:
        db.commit()
        db.refresh(record)
    except Exception as exc:
        db.rollback()
        logger.exception("Could not persist front matter update")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The front matter could not be saved. Try again.",
        ) from exc

    return _record_response(record)


@router.post("/conferences/{conference_id}/front-matter/import/{section}", response_model=FrontMatterImportResponse)
def import_front_matter_section(
    conference_id: str, section: str, db: DbSession, current: EditMembership,
    file: Annotated[UploadFile, File()], book_type: str = "research-paper",
) -> FrontMatterImportResponse:
    if section not in VALID_SECTIONS:
        raise HTTPException(status_code=404, detail="Front-matter section not found")
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    book = _book(db, conference, book_type, current.user.id)
    storage = _storage()
    try:
        stored = storage.store(file.file, file.filename)
        if not stored.storage_key.endswith(".docx"):
            raise PaperUploadError("Choose a DOCX file for front matter import.")
        extraction = extract_front_matter_docx(storage.path_for(stored.storage_key))
    except PaperUploadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Could not extract front-matter DOCX")
        raise HTTPException(status_code=422, detail="The DOCX could not be read.") from exc
    db.add(Document(university_id=current.membership.university_id, conference_id=conference.id, book_id=book.id,
                    kind=f"front_matter_{section}_source", original_filename=stored.original_filename,
                    storage_key=stored.storage_key, content_type=stored.content_type, sha256=stored.sha256,
                    file_size=stored.file_size, processing_status="imported", created_by_user_id=current.user.id))
    metadata, mapped = map_section(section, extraction)
    content = FrontMatterContent.model_validate(record.content_json)
    content.imported_sections[section] = extraction.blocks
    if section == "cover": content.cover = FrontMatterCover.model_validate(mapped)
    elif section == "title": content.title = FrontMatterTitle.model_validate(mapped)
    elif section == "committee":
        content.org = FrontMatterText(text=mapped.get("org", ""))
        content.tpc = FrontMatterText(text=mapped.get("tpc", ""))
    else: content.preface = FrontMatterText(text=mapped.get("text", ""))
    for asset in list(record.assets):
        if asset.section == section and asset.kind == "extracted":
            db.delete(asset)
    assets: list[FrontMatterAsset] = []
    for position, image in enumerate(extraction.images):
        saved = _asset_storage().store_image_bytes(image.data, image.filename)
        asset = FrontMatterAsset(record_id=record.id, section=section, position=position, kind="extracted", original_filename=saved.original_filename, storage_key=saved.storage_key, content_type=saved.content_type, sha256=saved.sha256, file_size=saved.file_size)
        db.add(asset); assets.append(asset)
    image_positions = {asset.original_filename: asset.position for asset in assets}
    for block in content.imported_sections[section]:
        if block.get("type") == "image" and isinstance(block.get("filename"), str):
            block["asset_position"] = image_positions.get(block["filename"])
    record.content_json = content.model_dump(mode="json")
    record.updated_by_user_id = current.user.id
    db.commit()
    for asset in assets: db.refresh(asset)
    return FrontMatterImportResponse(section=section, metadata=metadata, content=mapped, warnings=extraction.warnings, assets=[_asset_response(a) for a in assets])


@router.post("/conferences/{conference_id}/front-matter/committee-image", response_model=FrontMatterAssetResponse)
def upload_committee_image(conference_id: str, db: DbSession, current: EditMembership, file: Annotated[UploadFile, File()], book_type: str = "research-paper") -> FrontMatterAssetResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    try: saved = _asset_storage().store_image(file.file, file.filename, file.content_type)
    except PaperUploadError as exc: raise HTTPException(status_code=422, detail=str(exc)) from exc
    old_keys = _remove_committee_assets(db, record)
    db.flush()  # delete the old row first: the new one takes the same (record, section, position) slot
    asset = FrontMatterAsset(record_id=record.id, section="committee", position=10_000, kind="optional_image", original_filename=saved.original_filename, storage_key=saved.storage_key, content_type=saved.content_type, sha256=saved.sha256, file_size=saved.file_size)
    content = FrontMatterContent.model_validate(record.content_json); content.committee_image_enabled = True; record.content_json = content.model_dump(mode="json")
    db.add(asset)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        _delete_asset_files([saved.storage_key])
        raise
    db.refresh(asset)
    _delete_asset_files(old_keys)
    return _asset_response(asset)


def _remove_committee_assets(db: Session, record: FrontMatterRecord) -> list[str]:
    keys: list[str] = []
    for asset in list(record.assets):
        if asset.section == "committee" and asset.kind == "optional_image":
            keys.append(asset.storage_key)
            db.delete(asset)
    return keys


def _delete_asset_files(keys: list[str]) -> None:
    """Remove stored files whose records are already gone (called after a successful commit)."""
    storage = _asset_storage()
    for key in keys:
        try:
            storage.delete(key)
        except (OSError, ValueError):
            logger.exception("Front-matter asset record removed, but its file %s could not be deleted", key)


@router.delete(
    "/conferences/{conference_id}/front-matter/committee-image",
    status_code=204,
    response_model=None,
)
def remove_committee_image(conference_id: str, db: DbSession, current: EditMembership, book_type: str = "research-paper") -> None:
    conference = _require_conference(db, conference_id, current.membership.university_id); record = _record(db, conference, book_type, current.user.id)
    old_keys = _remove_committee_assets(db, record)
    content = FrontMatterContent.model_validate(record.content_json); content.committee_image_enabled = False; record.content_json = content.model_dump(mode="json"); db.commit()
    _delete_asset_files(old_keys)


@router.get("/conferences/{conference_id}/front-matter/assets/{asset_id}", response_class=FileResponse)
def get_front_matter_asset(conference_id: str, asset_id: str, db: DbSession, current: CurrentMembership = Depends(current_membership), book_type: str = "research-paper") -> FileResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id); record = _record(db, conference, book_type, current.user.id)
    asset = next((value for value in record.assets if value.id == asset_id), None)
    if asset is None: raise HTTPException(status_code=404, detail="Asset not found")
    path = _asset_storage().path_for(asset.storage_key)
    if not path.is_file(): raise HTTPException(status_code=404, detail="Asset file is unavailable")
    return FileResponse(path, media_type=asset.content_type, filename=asset.original_filename, headers={"X-Content-Type-Options": "nosniff"})
