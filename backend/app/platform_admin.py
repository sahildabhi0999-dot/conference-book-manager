"""Platform-admin-only management APIs."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.dependencies import DbSession, require_platform_admin
from app.models import AuditEvent, Conference, Membership, Role, University, User
from app.schemas import (
    ConferenceCreateRequest,
    ConferenceResponse,
    ConferenceUpdateRequest,
    UniversityCreateRequest,
    UniversityResponse,
    UniversityUpdateRequest,
)
from app.security import hash_password

router = APIRouter(prefix="/platform-admin", tags=["platform-admin"])
PlatformAdmin = Annotated[User, Depends(require_platform_admin())]


def _record_audit(
    db: Session,
    *,
    university_id: str,
    actor: User,
    action: str,
    entity_type: str,
    entity_id: str,
    details: dict,
) -> None:
    db.add(
        AuditEvent(
            university_id=university_id,
            actor_user_id=actor.id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            details=details,
        )
    )


def _commit_or_conflict(db: Session, detail: str) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


def _flush_or_conflict(db: Session, detail: str) -> None:
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


def _get_university(db: Session, university_id: str) -> University:
    university = db.get(University, university_id)
    if university is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="University not found")
    return university


def _get_conference(db: Session, conference_id: str) -> Conference:
    conference = db.get(Conference, conference_id)
    if conference is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conference not found")
    return conference


@router.get("/universities", response_model=list[UniversityResponse])
def list_universities(db: DbSession, _: PlatformAdmin) -> list[University]:
    return list(db.scalars(select(University).order_by(University.name, University.id)))


@router.post(
    "/universities",
    response_model=UniversityResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_university(
    payload: UniversityCreateRequest,
    db: DbSession,
    actor: PlatformAdmin,
) -> University:
    if db.scalar(select(University.id).where(University.slug == payload.slug)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="University slug already exists")

    owner_email = payload.owner_email.lower() if payload.owner_email is not None else None
    if owner_email is not None and db.scalar(
        select(User.id).where(func.lower(User.email) == owner_email)
    ) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User email already exists")

    university = University(
        name=payload.name,
        slug=payload.slug,
        is_active=payload.is_active,
    )
    db.add(university)
    _flush_or_conflict(db, "University slug already exists")
    if owner_email is not None and payload.owner_password is not None:
        owner = User(
            email=owner_email,
            password_hash=hash_password(payload.owner_password),
        )
        db.add(owner)
        _flush_or_conflict(db, "User email already exists")
        db.add(
            Membership(
                university_id=university.id,
                user_id=owner.id,
                role=Role.OWNER.value,
            )
        )
    _record_audit(
        db,
        university_id=university.id,
        actor=actor,
        action="platform_admin.university.create",
        entity_type="university",
        entity_id=university.id,
        details={
            "slug": university.slug,
            "owner_account_created": owner_email is not None,
        },
    )
    _commit_or_conflict(db, "University or owner account conflicts with an existing record")
    db.refresh(university)
    return university


@router.get("/universities/{university_id}", response_model=UniversityResponse)
def get_university(
    university_id: str,
    db: DbSession,
    _: PlatformAdmin,
) -> University:
    return _get_university(db, university_id)


@router.patch("/universities/{university_id}", response_model=UniversityResponse)
def update_university(
    university_id: str,
    payload: UniversityUpdateRequest,
    db: DbSession,
    actor: PlatformAdmin,
) -> University:
    university = _get_university(db, university_id)
    changes = payload.model_dump(exclude_unset=True)
    new_slug = changes.get("slug")
    if new_slug is not None and new_slug != university.slug:
        slug_taken = db.scalar(
            select(University.id).where(
                University.slug == new_slug,
                University.id != university.id,
            )
        )
        if slug_taken is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="University slug already exists",
            )

    for field, value in changes.items():
        setattr(university, field, value)
    _record_audit(
        db,
        university_id=university.id,
        actor=actor,
        action="platform_admin.university.update",
        entity_type="university",
        entity_id=university.id,
        details={"changed_fields": sorted(changes)},
    )
    _commit_or_conflict(db, "University update conflicts with an existing record")
    db.refresh(university)
    return university


@router.get("/conferences", response_model=list[ConferenceResponse])
def list_conferences(
    db: DbSession,
    _: PlatformAdmin,
    university_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
) -> list[Conference]:
    statement = select(Conference)
    if university_id is not None:
        statement = statement.where(Conference.university_id == university_id)
    return list(db.scalars(statement.order_by(Conference.year.desc(), Conference.title)))


@router.post(
    "/conferences",
    response_model=ConferenceResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_conference(
    payload: ConferenceCreateRequest,
    db: DbSession,
    actor: PlatformAdmin,
) -> Conference:
    university = _get_university(db, payload.university_id)
    conference = Conference(
        university_id=university.id,
        title=payload.title,
        year=payload.year,
        source_system=payload.source_system,
        source_external_id=payload.source_external_id,
        is_active=payload.is_active,
    )
    if payload.source_system is not None:
        existing_conference = db.scalar(
            select(Conference.id).where(
                Conference.university_id == payload.university_id,
                Conference.source_system == payload.source_system,
                Conference.source_external_id == payload.source_external_id,
            )
        )
        if existing_conference is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Conference source record already exists for this university",
            )
    db.add(conference)
    _flush_or_conflict(db, "Conference conflicts with an existing record")
    _record_audit(
        db,
        university_id=university.id,
        actor=actor,
        action="platform_admin.conference.create",
        entity_type="conference",
        entity_id=conference.id,
        details={"title": conference.title},
    )
    _commit_or_conflict(db, "Conference conflicts with an existing record")
    db.refresh(conference)
    return conference


@router.get("/conferences/{conference_id}", response_model=ConferenceResponse)
def get_conference(
    conference_id: str,
    db: DbSession,
    _: PlatformAdmin,
) -> Conference:
    return _get_conference(db, conference_id)


@router.patch("/conferences/{conference_id}", response_model=ConferenceResponse)
def update_conference(
    conference_id: str,
    payload: ConferenceUpdateRequest,
    db: DbSession,
    actor: PlatformAdmin,
) -> Conference:
    conference = _get_conference(db, conference_id)
    changes = payload.model_dump(exclude_unset=True)
    previous_university_id = conference.university_id

    if "university_id" in changes:
        _get_university(db, changes["university_id"])

    source_system = changes.get("source_system", conference.source_system)
    source_external_id = changes.get("source_external_id", conference.source_external_id)
    if (source_system is None) != (source_external_id is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Source system and external ID must be provided together",
        )

    for field, value in changes.items():
        setattr(conference, field, value)
    details: dict[str, object] = {"changed_fields": sorted(changes)}
    if conference.university_id != previous_university_id:
        details["previous_university_id"] = previous_university_id
        _record_audit(
            db,
            university_id=previous_university_id,
            actor=actor,
            action="platform_admin.conference.update",
            entity_type="conference",
            entity_id=conference.id,
            details={
                "changed_fields": sorted(changes),
                "moved_to_university_id": conference.university_id,
            },
        )
    _record_audit(
        db,
        university_id=conference.university_id,
        actor=actor,
        action="platform_admin.conference.update",
        entity_type="conference",
        entity_id=conference.id,
        details=details,
    )
    _commit_or_conflict(db, "Conference update conflicts with an existing record")
    db.refresh(conference)
    return conference
