"""Persistent per-book formatting-template endpoints."""

import logging
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.permissions import AnyMembership, EditMembership, OwnerMembership  # approved permission matrix
from app.dependencies import CurrentMembership, DbSession, current_membership, require_roles
from app.front_matter import VALID_BOOK_TYPES, _book, _require_conference, insert_or_reuse
from app.models import AuditEvent, Document, FormattingTemplateRecord, Role
from app.schemas import FormattingTemplateResponse, FormattingTemplateSettings
from app.front_matter_storage import FrontMatterAssetStorage
from app.paper_storage import PaperUploadError
from app.config import get_settings

router = APIRouter(tags=["formatting templates"])
logger = logging.getLogger(__name__)


def _defaults(conference) -> FormattingTemplateSettings:
    source = conference.source_payload if isinstance(conference.source_payload, dict) else {}
    organization = str(source.get("organization") or source.get("organization_name") or "")
    return FormattingTemplateSettings(
        header_conf=conference.title, header_org=organization,
        header_year=str(conference.year), footer_text=f"{conference.title} {conference.year}",
    )


def _record(db: Session, conference, book_type: str, user_id: str) -> FormattingTemplateRecord:
    if book_type not in VALID_BOOK_TYPES:
        raise HTTPException(status_code=404, detail="Book not found")
    book = _book(db, conference, book_type, user_id)
    record = db.scalar(select(FormattingTemplateRecord).where(FormattingTemplateRecord.book_id == book.id))
    if record is None:
        record = FormattingTemplateRecord(
            conference_id=conference.id, book_id=book.id,
            settings_json=_defaults(conference).model_dump(mode="json"),
            created_by_user_id=user_id, updated_by_user_id=user_id,
        )
        record = insert_or_reuse(db, record, select(FormattingTemplateRecord).where(FormattingTemplateRecord.book_id == book.id))
    return record


def _response(record: FormattingTemplateRecord) -> FormattingTemplateResponse:
    return FormattingTemplateResponse(
        settings=FormattingTemplateSettings.model_validate(record.settings_json), updated_at=record.updated_at
    )


@router.get("/conferences/{conference_id}/formatting-template", response_model=FormattingTemplateResponse)
def get_template(conference_id: str, db: DbSession, current: CurrentMembership = Depends(current_membership), book_type: str = "research-paper") -> FormattingTemplateResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    db.commit()
    db.refresh(record)
    return _response(record)


@router.put("/conferences/{conference_id}/formatting-template", response_model=FormattingTemplateResponse)
def save_template(conference_id: str, payload: FormattingTemplateSettings, db: DbSession, current: EditMembership, book_type: str = "research-paper") -> FormattingTemplateResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    record.settings_json = payload.model_dump(mode="json")
    record.updated_by_user_id = current.user.id
    db.add(AuditEvent(
        university_id=current.membership.university_id, actor_user_id=current.user.id,
        action="update_formatting_template", entity_type="conference", entity_id=conference.id,
        details={"book_type": book_type, "updated_at": datetime.now(timezone.utc).isoformat()},
    ))
    try:
        db.commit()
        db.refresh(record)
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="The formatting template could not be saved. Try again.") from exc
    return _response(record)

def _storage() -> FrontMatterAssetStorage:
    settings = get_settings()
    return FrontMatterAssetStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)


def _logo_storage() -> FrontMatterAssetStorage:
    settings = get_settings()
    return FrontMatterAssetStorage(
        settings.paper_storage_dir, settings.header_logo_max_upload_bytes
    )


def _header_logo_asset(
    db: Session,
    record: FormattingTemplateRecord,
    position: Literal["left", "center", "right"],
) -> Document:
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    if position == "left":
        asset_id = settings.header_left_logo_asset_id
    elif position == "center":
        asset_id = settings.header_center_logo_asset_id
    else:
        asset_id = settings.header_right_logo_asset_id
    if not asset_id:
        raise HTTPException(status_code=404, detail="Header logo not found")
    asset = db.scalar(
        select(Document).where(
            Document.id == asset_id,
            Document.book_id == record.book_id,
            Document.kind == "formatting_template_header_logo",
        )
    )
    if asset is None:
        raise HTTPException(status_code=404, detail="Header logo not found")
    return asset


@router.post(
    "/conferences/{conference_id}/formatting-template/header-logo/{position}",
    response_model=FormattingTemplateResponse,
)
def upload_header_logo(
    conference_id: str,
    db: DbSession,
    current: EditMembership,
    file: Annotated[UploadFile, File()],
    position: Literal["left", "center", "right"],
    book_type: str = "research-paper",
) -> FormattingTemplateResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    book = _book(db, conference, book_type, current.user.id)
    storage = _logo_storage()
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    try:
        stored = storage.store_logo(file.file, file.filename, file.content_type)
    except PaperUploadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    old_asset = None
    try:
        if position == "left":
            old_asset_id = settings.header_left_logo_asset_id
        elif position == "center":
            old_asset_id = settings.header_center_logo_asset_id
        else:
            old_asset_id = settings.header_right_logo_asset_id
        if old_asset_id:
            old_asset = db.scalar(
                select(Document).where(
                    Document.id == old_asset_id,
                    Document.book_id == book.id,
                    Document.kind == "formatting_template_header_logo",
                )
            )
        asset = Document(
            university_id=current.membership.university_id,
            conference_id=conference.id,
            book_id=book.id,
            kind="formatting_template_header_logo",
            original_filename=stored.original_filename,
            storage_key=stored.storage_key,
            content_type=stored.content_type,
            sha256=stored.sha256,
            file_size=stored.file_size,
            processing_status="uploaded",
            created_by_user_id=current.user.id,
        )
        db.add(asset)
        db.flush()
        if position == "left":
            settings.header_left_logo_asset_id = asset.id
            settings.header_left_logo_asset_name = asset.original_filename
            settings.header_left_logo_asset_content_type = asset.content_type
        elif position == "center":
            settings.header_center_logo_asset_id = asset.id
            settings.header_center_logo_asset_name = asset.original_filename
            settings.header_center_logo_asset_content_type = asset.content_type
        else:
            settings.header_right_logo_asset_id = asset.id
            settings.header_right_logo_asset_name = asset.original_filename
            settings.header_right_logo_asset_content_type = asset.content_type
        record.settings_json = settings.model_dump(mode="json")
        record.updated_by_user_id = current.user.id
        if old_asset is not None:
            db.delete(old_asset)
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        try:
            storage.delete(stored.storage_key)
        except OSError:
            logger.exception("Could not remove an uncommitted header-logo upload")
        logger.exception("Could not save a header logo")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The header logo could not be saved. Try again.",
        ) from exc

    if old_asset is not None:
        try:
            storage.delete(old_asset.storage_key)
        except OSError:
            logger.exception("Could not remove the replaced header-logo file")
    return _response(record)


@router.get(
    "/conferences/{conference_id}/formatting-template/header-logo/{position}"
)
def get_header_logo(
    conference_id: str,
    position: Literal["left", "center", "right"],
    db: DbSession,
    current: CurrentMembership = Depends(current_membership),
    book_type: str = "research-paper",
) -> FileResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    db.commit()
    asset = _header_logo_asset(db, record, position)
    storage = _logo_storage()
    try:
        path = storage.path_for(asset.storage_key)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Header logo not found") from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Header logo file is unavailable")
    return FileResponse(
        path,
        media_type=asset.content_type,
        filename=asset.original_filename,
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.delete(
    "/conferences/{conference_id}/formatting-template/header-logo/{position}",
    status_code=204,
    response_model=None,
)
def remove_header_logo(
    conference_id: str,
    db: DbSession,
    current: EditMembership,
    position: Literal["left", "center", "right"],
    book_type: str = "research-paper",
) -> None:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    asset = None
    if position == "left":
        asset_id = settings.header_left_logo_asset_id
    elif position == "center":
        asset_id = settings.header_center_logo_asset_id
    else:
        asset_id = settings.header_right_logo_asset_id
    if asset_id:
        asset = db.scalar(
            select(Document).where(
                Document.id == asset_id,
                Document.book_id == record.book_id,
                Document.kind == "formatting_template_header_logo",
            )
        )
    if position == "left":
        settings.header_left_logo_asset_id = None
        settings.header_left_logo_asset_name = ""
        settings.header_left_logo_asset_content_type = ""
    elif position == "center":
        settings.header_center_logo_asset_id = None
        settings.header_center_logo_asset_name = ""
        settings.header_center_logo_asset_content_type = ""
    else:
        settings.header_right_logo_asset_id = None
        settings.header_right_logo_asset_name = ""
        settings.header_right_logo_asset_content_type = ""
    record.settings_json = settings.model_dump(mode="json")
    record.updated_by_user_id = current.user.id
    if asset is not None:
        db.delete(asset)
    try:
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not remove a header logo")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The header logo could not be removed. Try again.",
        ) from exc
    if asset is not None:
        try:
            _logo_storage().delete(asset.storage_key)
        except OSError:
            logger.exception("Could not remove the header-logo file")


@router.post("/conferences/{conference_id}/formatting-template/cover-image", response_model=FormattingTemplateResponse)
def upload_cover_image(conference_id: str, db: DbSession, current: EditMembership, file: Annotated[UploadFile, File()], book_type: str = "research-paper") -> FormattingTemplateResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    book = _book(db, conference, book_type, current.user.id)
    try:
        stored = _storage().store_image(file.file, file.filename, file.content_type)
    except PaperUploadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    for old in db.scalars(select(Document).where(Document.book_id == book.id, Document.kind == "formatting_template_cover")):
        db.delete(old)
    asset = Document(university_id=current.membership.university_id, conference_id=conference.id, book_id=book.id, kind="formatting_template_cover", original_filename=stored.original_filename, storage_key=stored.storage_key, content_type=stored.content_type, sha256=stored.sha256, file_size=stored.file_size, processing_status="uploaded", created_by_user_id=current.user.id)
    db.add(asset); db.flush()
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    settings.cover_image_id = asset.id; settings.cover_image_name = asset.original_filename; settings.cover_image_content_type = asset.content_type
    settings.cover_image_x = 50; settings.cover_image_y = 50; settings.cover_image_zoom = 100  # a new picture starts centred
    record.settings_json = settings.model_dump(mode="json"); record.updated_by_user_id = current.user.id
    db.commit(); db.refresh(record)
    return _response(record)


@router.get("/conferences/{conference_id}/formatting-template/cover-image")
def get_cover_image(conference_id: str, db: DbSession, current: CurrentMembership = Depends(current_membership), book_type: str = "research-paper") -> FileResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    if not settings.cover_image_id:
        raise HTTPException(status_code=404, detail="Cover image not found")
    asset = db.scalar(select(Document).where(Document.id == settings.cover_image_id, Document.book_id == record.book_id, Document.kind == "formatting_template_cover"))
    if asset is None: raise HTTPException(status_code=404, detail="Cover image not found")
    path = _storage().path_for(asset.storage_key)
    if not path.is_file(): raise HTTPException(status_code=404, detail="Cover image file is unavailable")
    return FileResponse(path, media_type=asset.content_type, filename=asset.original_filename, headers={"X-Content-Type-Options":"nosniff"})


@router.delete(
    "/conferences/{conference_id}/formatting-template/cover-image",
    status_code=204,
    response_model=None,
)
def remove_cover_image(conference_id: str, db: DbSession, current: EditMembership, book_type: str = "research-paper") -> None:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    record = _record(db, conference, book_type, current.user.id)
    settings = FormattingTemplateSettings.model_validate(record.settings_json)
    if settings.cover_image_id:
        asset = db.scalar(select(Document).where(Document.id == settings.cover_image_id, Document.book_id == record.book_id, Document.kind == "formatting_template_cover"))
        if asset is not None: db.delete(asset)
    settings.cover_image_id = None; settings.cover_image_name = ""; settings.cover_image_content_type = ""
    settings.cover_image_x = 50; settings.cover_image_y = 50; settings.cover_image_zoom = 100
    record.settings_json = settings.model_dump(mode="json"); record.updated_by_user_id = current.user.id
    db.commit()