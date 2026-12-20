"""Owner-only research-paper upload and metadata review endpoints."""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.permissions import AnyMembership, EditMembership, OwnerMembership  # approved permission matrix
from app.config import get_settings
from app.dependencies import CurrentMembership, DbSession, require_roles
from app.front_matter import _book
from app.models import Conference, Document, Role
from app.paper_extraction import ExtractionResult, extract_paper
from app.paper_storage import PaperStorage, PaperStorageError, PaperUploadError, StoredPaperFile
from app.schemas import DuplicatePaperRef, PaperResponse, PaperReviewRequest
from app.schemas import PaperOrderRequest

logger = logging.getLogger(__name__)
router = APIRouter(tags=["research papers"])


def _storage() -> PaperStorage:
    settings = get_settings()
    return PaperStorage(settings.paper_storage_dir, settings.paper_max_upload_bytes)


def _require_conference(
    db: Session, conference_id: str, university_id: str
) -> Conference:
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


def _paper_statement(paper_id: str, conference_id: str, university_id: str):
    return select(Document).where(
        Document.id == paper_id,
        Document.conference_id == conference_id,
        Document.university_id == university_id,
        Document.kind == "research_paper",
    )


def _require_paper(
    db: Session, paper_id: str, conference_id: str, university_id: str
) -> Document:
    paper = db.scalar(_paper_statement(paper_id, conference_id, university_id))
    if paper is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Paper not found")
    return paper


def _apply_extraction(
    db: Session, paper: Document, storage: PaperStorage
) -> PaperResponse:
    try:
        result = extract_paper(storage.path_for(paper.storage_key))
    except PaperStorageError:
        result = ExtractionResult(
            "failed",
            None,
            "The stored file is unavailable. Remove it and upload the paper again.",
        )

    paper.extraction_status = result.status
    paper.extraction_error = result.error
    paper.extracted_metadata = result.metadata
    paper.processing_status = "failed" if result.status == "failed" else "needs_review"
    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not persist paper extraction state")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper was stored, but its extraction status could not be saved.",
        ) from exc
    return PaperResponse.model_validate(paper)


@router.post(
    "/conferences/{conference_id}/papers",
    response_model=PaperResponse,
    status_code=status.HTTP_201_CREATED,
)
def upload_paper(
    conference_id: str,
    db: DbSession,
    current: EditMembership,
    file: Annotated[UploadFile, File()],
    insert_after_id: Annotated[str | None, Query()] = None,
    book_position: Annotated[int | None, Query()] = None,
) -> PaperResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    book = _book(db, conference, "research-paper", current.user.id)
    storage = _storage()
    try:
        stored = storage.store(file.file, file.filename)
    except PaperUploadError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except OSError as exc:
        logger.exception("Could not store uploaded research paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper could not be stored. Try again later.",
        ) from exc

    if insert_after_id:
        target_paper = _require_paper(db, insert_after_id, conference_id, current.membership.university_id)
        target_position = target_paper.book_position + 1
        db.execute(
            update(Document)
            .where(
                Document.conference_id == conference_id,
                Document.university_id == current.membership.university_id,
                Document.book_id == book.id,
                Document.kind == "research_paper",
                Document.book_position >= target_position,
            )
            .values(book_position=Document.book_position + 1)
        )
        computed_position = target_position
    elif book_position is not None:
        target_position = max(1, book_position)
        db.execute(
            update(Document)
            .where(
                Document.conference_id == conference_id,
                Document.university_id == current.membership.university_id,
                Document.book_id == book.id,
                Document.kind == "research_paper",
                Document.book_position >= target_position,
            )
            .values(book_position=Document.book_position + 1)
        )
        computed_position = target_position
    else:
        computed_position = (
            db.scalar(
                select(func.max(Document.book_position)).where(
                    Document.conference_id == conference_id,
                    Document.university_id == current.membership.university_id,
                    Document.book_id == book.id,
                    Document.kind == "research_paper",
                )
            )
            or 0
        ) + 1

    duplicate = db.scalar(
        select(Document)
        .where(
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "research_paper",
            Document.sha256 == stored.sha256,
        )
        .order_by(Document.created_at)
        .limit(1)
    )
    paper = Document(
        university_id=current.membership.university_id,
        conference_id=conference_id,
        book_id=book.id,
        kind="research_paper",
        book_position=computed_position,
        original_filename=stored.original_filename,
        storage_key=stored.storage_key,
        content_type=stored.content_type,
        sha256=stored.sha256,
        file_size=stored.file_size,
        processing_status="uploaded",
        created_by_user_id=current.user.id,
    )
    db.add(paper)
    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        _remove_stored_file(storage, stored)
        logger.exception("Could not persist uploaded research paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper could not be saved. Try again later.",
        ) from exc
    response = PaperResponse.model_validate(paper)
    if duplicate is not None:
        # Kept (an identical upload may be intentional), but the user is told straight away.
        response.duplicate_of = DuplicatePaperRef(id=duplicate.id, original_filename=duplicate.original_filename)
    return response


@router.post(
    "/conferences/{conference_id}/papers/{paper_id}/replace",
    response_model=PaperResponse,
)
def replace_paper(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: EditMembership,
    file: Annotated[UploadFile, File()],
) -> PaperResponse:
    conference = _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    storage = _storage()
    try:
        stored = storage.store(file.file, file.filename)
    except PaperUploadError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except OSError as exc:
        logger.exception("Could not store replacement research paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The replacement paper could not be stored. Try again later.",
        ) from exc

    try:
        staged_delete = storage.stage_delete(paper.storage_key)
    except (OSError, PaperStorageError) as exc:
        _remove_stored_file(storage, stored)
        logger.exception("Could not stage old paper removal")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The replacement could not be prepared. Try again later.",
        ) from exc

    paper.original_filename = stored.original_filename
    paper.storage_key = stored.storage_key
    paper.content_type = stored.content_type
    paper.sha256 = stored.sha256
    paper.file_size = stored.file_size
    paper.processing_status = "uploaded"
    paper.extraction_status = None
    paper.extraction_error = None
    paper.extracted_metadata = None

    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        _remove_stored_file(storage, stored)
        storage.restore_delete(staged_delete)
        logger.exception("Could not persist replaced research paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The replacement paper could not be saved. Try again later.",
        ) from exc

    try:
        storage.finalize_delete(staged_delete)
    except OSError:
        logger.exception("Old paper file cleanup failed after replacement")

    return _begin_extraction(db, paper, storage)


@router.get(
    "/conferences/{conference_id}/papers",
    response_model=list[PaperResponse],
)
def list_papers(
    conference_id: str,
    db: DbSession,
    current: AnyMembership,
) -> list[PaperResponse]:
    _require_conference(db, conference_id, current.membership.university_id)
    papers = db.scalars(
        select(Document)
        .where(
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.kind == "research_paper",
        )
        .order_by(Document.book_position, Document.created_at.desc(), Document.id)
    )
    return [PaperResponse.model_validate(paper) for paper in papers]


@router.put(
    "/conferences/{conference_id}/books/{book_type}/papers/order",
    response_model=list[PaperResponse],
)
def save_paper_order(
    conference_id: str,
    book_type: str,
    payload: PaperOrderRequest,
    db: DbSession,
    current: EditMembership,
) -> list[PaperResponse]:
    if book_type != "research-paper":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Book not found")
    conference = _require_conference(db, conference_id, current.membership.university_id)
    book = _book(db, conference, book_type, current.user.id)
    papers = list(db.scalars(
        select(Document).where(
            Document.conference_id == conference_id,
            Document.university_id == current.membership.university_id,
            Document.book_id == book.id,
            Document.kind == "research_paper",
        )
    ))
    by_id = {paper.id: paper for paper in papers}
    if len(payload.paper_ids) != len(by_id) or set(payload.paper_ids) != set(by_id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Order must contain every paper in this book exactly once.",
        )

    for position, paper_id in enumerate(payload.paper_ids):
        by_id[paper_id].book_position = position
    try:
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not persist book paper order")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The book order could not be saved. Try again.",
        ) from exc
    return [PaperResponse.model_validate(by_id[paper_id]) for paper_id in payload.paper_ids]


@router.get(
    "/conferences/{conference_id}/papers/{paper_id}",
    response_model=PaperResponse,
)
def get_paper(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: AnyMembership,
) -> PaperResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    return PaperResponse.model_validate(paper)


@router.get(
    "/conferences/{conference_id}/papers/{paper_id}/file",
    response_class=FileResponse,
)
def get_paper_file(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: AnyMembership,
) -> FileResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    storage = _storage()
    try:
        path = storage.path_for(paper.storage_key)
    except PaperStorageError as exc:
        logger.exception("Could not safely resolve original research paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The original paper file could not be read.",
        ) from exc
    if not path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="The original paper file is unavailable.",
        )
    return FileResponse(
        path,
        media_type=paper.content_type,
        filename=paper.original_filename,
        content_disposition_type="inline",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.patch(
    "/conferences/{conference_id}/papers/{paper_id}",
    response_model=PaperResponse,
)
def save_reviewed_metadata(
    conference_id: str,
    paper_id: str,
    payload: PaperReviewRequest,
    db: DbSession,
    current: EditMembership,
) -> PaperResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    paper.reviewed_metadata = payload.model_dump()
    paper.processing_status = "reviewed"
    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not save reviewed paper metadata")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The reviewed metadata could not be saved. Try again.",
        ) from exc
    return PaperResponse.model_validate(paper)


@router.post(
    "/conferences/{conference_id}/papers/{paper_id}/finalize",
    response_model=PaperResponse,
)
def finalize_paper(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: EditMembership,
) -> PaperResponse:
    """Mark a reviewed paper as final. Saving its details again (PATCH) reopens it as 'reviewed'."""
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    if paper.reviewed_metadata is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Save the reviewed paper details before finalizing.",
        )
    paper.processing_status = "finalized"
    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not finalize paper")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper could not be finalized. Try again.",
        ) from exc
    return PaperResponse.model_validate(paper)


@router.post(
    "/conferences/{conference_id}/papers/{paper_id}/process",
    response_model=PaperResponse,
)
def process_uploaded_paper(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: EditMembership,
) -> PaperResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    if paper.processing_status != "uploaded":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This paper is not awaiting initial processing.",
        )
    return _begin_extraction(db, paper, _storage())


@router.post(
    "/conferences/{conference_id}/papers/{paper_id}/retry",
    response_model=PaperResponse,
)
def retry_paper_extraction(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: EditMembership,
) -> PaperResponse:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    if paper.processing_status not in {"failed", "processing"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only failed or interrupted extraction can be retried.",
        )
    return _begin_extraction(db, paper, _storage())


def _begin_extraction(
    db: Session, paper: Document, storage: PaperStorage
) -> PaperResponse:
    paper.processing_status = "processing"
    try:
        db.commit()
        db.refresh(paper)
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not mark paper extraction as started")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Paper processing could not be started. Try again later.",
        ) from exc
    return _apply_extraction(db, paper, storage)


@router.delete(
    "/conferences/{conference_id}/papers/{paper_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_model=None,
)
def delete_paper(
    conference_id: str,
    paper_id: str,
    db: DbSession,
    current: OwnerMembership,
) -> None:
    _require_conference(db, conference_id, current.membership.university_id)
    paper = _require_paper(db, paper_id, conference_id, current.membership.university_id)
    storage = _storage()
    try:
        staged_delete = storage.stage_delete(paper.storage_key)
    except (OSError, PaperStorageError) as exc:
        logger.exception("Could not safely stage research paper removal")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper could not be removed. Try again later.",
        ) from exc

    db.delete(paper)
    try:
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        storage.restore_delete(staged_delete)
        logger.exception("Could not remove research paper record")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper could not be removed. Try again later.",
        ) from exc

    try:
        storage.finalize_delete(staged_delete)
    except OSError as exc:
        logger.exception("Paper record was removed, but stored file cleanup failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The paper record was removed, but its stored file could not be cleaned up.",
        ) from exc


def _remove_stored_file(storage: PaperStorage, stored: StoredPaperFile) -> None:
    try:
        storage.delete(stored.storage_key)
    except (OSError, PaperStorageError):
        logger.exception("Could not clean up paper file after a database failure")
