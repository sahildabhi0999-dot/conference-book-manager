"""Read-only history of recorded changes for a conference (real audit events only).

No version snapshots or generated proceedings are stored by the application yet, so this lists
exactly what was recorded: front-matter saves, formatting-template saves and poster imports.
Nothing is invented and there is no restore/download here.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select

from app.dependencies import CurrentMembership, DbSession, current_membership
from app.front_matter import VALID_BOOK_TYPES
from app.models import AuditEvent, Conference, GeneratedBook, User

router = APIRouter(tags=["history"])
AnyMembership = Annotated[CurrentMembership, Depends(current_membership)]

# action -> (label, area, fixed book type or None meaning "read from details")
KNOWN_ACTIONS = {
    "update_front_matter": ("Front matter saved", "front_matter", None),
    "update_formatting_template": ("Formatting template saved", "formatting_template", None),
    "poster_import.commit": ("Posters imported", "posters", "poster"),
    "generate_book": ("Book PDF generated", "downloads", None),
    "poster.update": ("Poster edited", "posters", "poster"),
    "poster.reorder": ("Posters reordered", "posters", "poster"),
    "poster.delete": ("Poster deleted", "posters", "poster"),
    "poster.clear": ("All posters cleared", "posters", "poster"),
}
MAX_EVENTS = 200


@router.get("/conferences/{conference_id}/history")
def conference_history(
    conference_id: str,
    db: DbSession,
    current: AnyMembership,
    book_type: Annotated[str | None, Query()] = None,
) -> dict:
    university_id = current.membership.university_id
    conference = db.scalar(
        select(Conference).where(
            Conference.id == conference_id,
            Conference.university_id == university_id,
            Conference.is_active.is_(True),
        )
    )
    if conference is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conference not found")
    if book_type is not None and book_type not in VALID_BOOK_TYPES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Book not found")

    rows = db.execute(
        select(AuditEvent, User.email)
        .outerjoin(User, User.id == AuditEvent.actor_user_id)
        .where(
            AuditEvent.university_id == university_id,
            AuditEvent.entity_type == "conference",
            AuditEvent.entity_id == conference_id,
            AuditEvent.action.in_(list(KNOWN_ACTIONS)),
        )
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id)
        .limit(MAX_EVENTS * 3)
    ).all()

    events = []
    for event, email in rows:
        label, area, fixed = KNOWN_ACTIONS[event.action]
        kind = fixed or (event.details or {}).get("book_type") or "research-paper"
        if book_type is not None and kind != book_type:
            continue
        events.append(
            {
                "id": event.id,
                "at": event.created_at.isoformat() if event.created_at else None,
                "label": label,
                "area": area,
                "book_type": kind,
                "actor": email,
                "posters": (event.details or {}).get("posters"),
            }
        )
        if len(events) >= MAX_EVENTS:
            break
    downloads_query = select(GeneratedBook).where(GeneratedBook.conference_id == conference_id, GeneratedBook.university_id == university_id)
    if book_type is not None:
        downloads_query = downloads_query.where(GeneratedBook.book_type == book_type)
    downloads = [
        {
            "id": item.id,
            "label": f"{item.filename} ({item.page_count} pages)",
            "book_type": item.book_type,
            "at": item.created_at.isoformat() if item.created_at else None,
        }
        for item in db.scalars(downloads_query.order_by(GeneratedBook.created_at.desc()))
    ]
    return {"events": events, "downloads": downloads}
