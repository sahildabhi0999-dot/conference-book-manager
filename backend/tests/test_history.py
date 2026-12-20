"""History endpoint: real audit events only, tenant-scoped, filtered by book. Not run in sandbox."""

from sqlalchemy.orm import Session

from app.models import AuditEvent
from factories import auth_headers, create_conference, register_university, university_id_for


def _seed(client, db: Session, slug: str):
    token = register_university(client, slug)
    uid = university_id_for(client, token)
    conference = create_conference(db, university_id=uid, external_id=f"{slug}-1", title="Conf")
    return token, uid, conference.id


def _event(db: Session, uid: str, cid: str, action: str, **details) -> None:
    db.add(AuditEvent(university_id=uid, action=action, entity_type="conference", entity_id=cid, details=details))
    db.commit()


def test_empty_history_has_no_fabricated_records(client, db) -> None:
    token, _, cid = _seed(client, db, "hist-a")

    body = client.get(f"/conferences/{cid}/history", headers=auth_headers(token)).json()

    assert body == {"events": [], "downloads": []}


def test_lists_real_events_and_filters_by_book(client, db) -> None:
    token, uid, cid = _seed(client, db, "hist-b")
    _event(db, uid, cid, "update_front_matter", book_type="research-paper")
    _event(db, uid, cid, "update_formatting_template", book_type="poster")
    _event(db, uid, cid, "poster_import.commit", posters=3)
    _event(db, uid, cid, "something.else")

    headers = auth_headers(token)
    everything = client.get(f"/conferences/{cid}/history", headers=headers).json()["events"]
    posters = client.get(f"/conferences/{cid}/history?book_type=poster", headers=headers).json()["events"]

    assert len(everything) == 3
    assert sorted(e["label"] for e in posters) == ["Formatting template saved", "Posters imported"]
    assert client.get(f"/conferences/{cid}/history?book_type=nope", headers=headers).status_code == 404


def test_other_university_cannot_read_history(client, db) -> None:
    token, uid, cid = _seed(client, db, "hist-c")
    other, _, _ = _seed(client, db, "hist-d")
    _event(db, uid, cid, "update_front_matter")

    assert client.get(f"/conferences/{cid}/history", headers=auth_headers(other)).status_code == 404
    assert client.get(f"/conferences/{cid}/history").status_code == 401
