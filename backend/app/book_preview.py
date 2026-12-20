"""Book-scoped data endpoint for the interactive proceedings preview."""

import logging
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.dependencies import CurrentMembership, DbSession, current_membership
from app.front_matter import _book, _record_response, _require_conference, _source_value
from app.models import Document, FormattingTemplateRecord, FrontMatterRecord
from app.schemas import (
    BookPreviewResponse,
    ConferenceResponse,
    FrontMatterContent,
    FrontMatterCover,
    FrontMatterMetadata,
    FrontMatterResponse,
    FrontMatterTitle,
    FormattingTemplateSettings,
    PaperResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["book preview"])


@router.get(
    "/conferences/{conference_id}/books/{book_type}/preview",
    response_model=BookPreviewResponse,
)
def get_book_preview(
    conference_id: str,
    book_type: str,
    db: DbSession,
    current: CurrentMembership = Depends(current_membership),
) -> BookPreviewResponse:
    if book_type != "research-paper":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Book not found")
    conference = _require_conference(db, conference_id, current.membership.university_id)
    book = _book(db, conference, book_type, current.user.id)
    record = db.scalar(
        select(FrontMatterRecord).where(FrontMatterRecord.book_id == book.id)
    )
    template_record = db.scalar(
        select(FormattingTemplateRecord).where(
            FormattingTemplateRecord.book_id == book.id
        )
    )

    try:
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        logger.exception("Could not initialize the book for preview")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The book preview could not be loaded.",
        ) from exc

    if record is None:
        organization = _source_value(
            conference.source_payload,
            "organization",
            "organization_name",
            "institution",
            "institution_name",
            "org",
        ) or ""
        front_matter = FrontMatterResponse(
            meta=FrontMatterMetadata(name=conference.title, yearEd=str(conference.year)),
            fm=FrontMatterContent(
                cover=FrontMatterCover(
                    title=conference.title,
                    year=str(conference.year),
                    org=organization,
                ),
                title=FrontMatterTitle(title=conference.title, year=str(conference.year)),
            ),
        )
    else:
        try:
            front_matter = _record_response(record)
        except (TypeError, ValueError) as exc:
            logger.exception("Stored front matter is invalid for book preview")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Saved front matter could not be rendered.",
            ) from exc

    if template_record is None:
        source = conference.source_payload if isinstance(conference.source_payload, dict) else {}
        organization = str(
            source.get("organization") or source.get("organization_name") or ""
        )
        template = FormattingTemplateSettings(
            header_conf=conference.title,
            header_org=organization,
            header_year=str(conference.year),
            footer_text=f"{conference.title} {conference.year}",
        )
    else:
        try:
            template = FormattingTemplateSettings.model_validate(
                template_record.settings_json
            )
        except (TypeError, ValueError) as exc:
            logger.exception("Stored formatting template is invalid for book preview")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Saved formatting settings could not be rendered.",
            ) from exc

    papers = db.scalars(
        select(Document)
        .where(
            Document.book_id == book.id,
            Document.conference_id == conference.id,
            Document.university_id == current.membership.university_id,
            Document.kind == "research_paper",
        )
        .order_by(Document.book_position, Document.created_at, Document.id)
    )
    return BookPreviewResponse(
        book_id=book.id,
        book_type=book.kind,
        conference=ConferenceResponse.model_validate(conference),
        front_matter=front_matter,
        template=template,
        papers=[PaperResponse.model_validate(paper) for paper in papers],
    )