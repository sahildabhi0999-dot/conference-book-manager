"""Editing and reordering imported posters, and the History entries for poster changes.

NOTE: written against the project's existing fixtures; not executed in the authoring sandbox.
"""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Role
from factories import add_member, auth_headers, email_for, login, register_university, university_id_for
from test_poster_imports_api import _base, _seed, _stage, storage  # noqa: F401  (storage is a fixture)


def _posters(client: TestClient, token: str, cid: str) -> list[dict]:
    return client.get(f"/conferences/{cid}/posters", headers=auth_headers(token)).json()


def _book(client: TestClient, db: Session, slug: str = "edit-a") -> tuple[str, str]:
    token, cid = _seed(client, db, slug)
    batch = _stage(client, token, cid)
    assert client.post(f"{_base(cid)}/{batch}/commit", headers=auth_headers(token)).status_code == 201
    return token, cid


def _history(client: TestClient, token: str, cid: str) -> list[str]:
    body = client.get(f"/conferences/{cid}/history", params={"book_type": "poster"}, headers=auth_headers(token)).json()
    return [event["label"] for event in body["events"]]


def test_editing_changes_only_the_fields_sent(client, db, storage) -> None:
    token, cid = _book(client, db)
    poster = _posters(client, token, cid)[0]
    response = client.patch(
        f"/conferences/{cid}/posters/{poster['id']}",
        headers=auth_headers(token),
        json={"title": "  A corrected title  ", "abstract": "New abstract", "page": 7},
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["title"] == "A corrected title" and updated["abstract"] == "New abstract" and updated["page"] == 7
    assert updated["authors"] == poster["authors"] and updated["department"] == poster["department"]
    assert _posters(client, token, cid)[0]["title"] == "A corrected title"
    assert "Poster edited" in _history(client, token, cid)


def test_the_page_number_can_be_cleared(client, db, storage) -> None:
    token, cid = _book(client, db)
    poster = _posters(client, token, cid)[0]
    client.patch(f"/conferences/{cid}/posters/{poster['id']}", headers=auth_headers(token), json={"page": 3})
    cleared = client.patch(f"/conferences/{cid}/posters/{poster['id']}", headers=auth_headers(token), json={"page": None})
    assert cleared.status_code == 200 and cleared.json()["page"] is None


def test_invalid_edits_are_rejected(client, db, storage) -> None:
    token, cid = _book(client, db)
    pid = _posters(client, token, cid)[0]["id"]
    url = f"/conferences/{cid}/posters/{pid}"
    assert client.patch(url, headers=auth_headers(token), json={}).status_code == 422
    assert client.patch(url, headers=auth_headers(token), json={"title": "   "}).status_code == 422
    assert client.patch(url, headers=auth_headers(token), json={"authors": ""}).status_code == 422
    assert client.patch(url, headers=auth_headers(token), json={"page": 0}).status_code == 422
    assert client.patch(url, headers=auth_headers(token), json={"filename": "x.png"}).status_code == 422
    assert client.patch(url, headers=auth_headers(token), json={"title": "x" * 5001}).status_code == 422


def test_an_unchanged_edit_leaves_no_history_entry(client, db, storage) -> None:
    token, cid = _book(client, db)
    poster = _posters(client, token, cid)[0]
    client.patch(f"/conferences/{cid}/posters/{poster['id']}", headers=auth_headers(token), json={"title": poster["title"]})
    assert "Poster edited" not in _history(client, token, cid)


def test_editors_edit_viewers_cannot_and_other_universities_cannot_reach_a_poster(client, db, storage) -> None:
    """Approved permission matrix: editors edit posters, only owners delete, viewers read."""
    token, cid = _book(client, db)
    pid = _posters(client, token, cid)[0]["id"]
    add_member(db, university_id=university_id_for(client, token), slug="edit-a", role=Role.EDITOR, local="editor")
    add_member(db, university_id=university_id_for(client, token), slug="edit-a", role=Role.VIEWER, local="viewer")
    editor = login(client, email_for("edit-a", "editor"))
    viewer = login(client, email_for("edit-a", "viewer"))
    assert client.patch(f"/conferences/{cid}/posters/{pid}", headers=auth_headers(editor), json={"title": "x"}).status_code == 200
    assert client.patch(f"/conferences/{cid}/posters/{pid}", headers=auth_headers(viewer), json={"title": "y"}).status_code == 403
    assert client.delete(f"/conferences/{cid}/posters/{pid}", headers=auth_headers(editor)).status_code == 403
    assert client.delete(f"/conferences/{cid}/posters", headers=auth_headers(editor)).status_code == 403
    outsider = register_university(client, "edit-b")
    assert client.patch(f"/conferences/{cid}/posters/{pid}", headers=auth_headers(outsider), json={"title": "x"}).status_code == 404


def test_reordering_renumbers_from_one_and_is_recorded(client, db, storage) -> None:
    token, cid = _book(client, db)
    before = _posters(client, token, cid)
    assert len(before) >= 2
    reversed_ids = [poster["id"] for poster in reversed(before)]
    response = client.put(f"/conferences/{cid}/posters/order", headers=auth_headers(token), json={"poster_ids": reversed_ids})
    assert response.status_code == 200, response.text
    after = _posters(client, token, cid)
    assert [poster["id"] for poster in after] == reversed_ids
    assert [poster["position"] for poster in after] == list(range(1, len(after) + 1))
    assert "Posters reordered" in _history(client, token, cid)


def test_reordering_needs_every_poster_exactly_once(client, db, storage) -> None:
    token, cid = _book(client, db)
    ids = [poster["id"] for poster in _posters(client, token, cid)]
    url = f"/conferences/{cid}/posters/order"
    assert client.put(url, headers=auth_headers(token), json={"poster_ids": ids[:-1]}).status_code == 422
    assert client.put(url, headers=auth_headers(token), json={"poster_ids": ids + ids[:1]}).status_code == 422
    assert client.put(url, headers=auth_headers(token), json={"poster_ids": ["not-a-poster", *ids[1:]]}).status_code == 422
    assert [poster["id"] for poster in _posters(client, token, cid)] == ids  # nothing changed


def test_an_unchanged_order_leaves_no_history_entry(client, db, storage) -> None:
    token, cid = _book(client, db)
    ids = [poster["id"] for poster in _posters(client, token, cid)]
    assert client.put(f"/conferences/{cid}/posters/order", headers=auth_headers(token), json={"poster_ids": ids}).status_code == 200
    assert "Posters reordered" not in _history(client, token, cid)


def test_deleting_and_clearing_are_now_recorded(client, db, storage) -> None:
    token, cid = _book(client, db)
    pid = _posters(client, token, cid)[0]["id"]
    assert client.delete(f"/conferences/{cid}/posters/{pid}", headers=auth_headers(token)).status_code == 204
    assert client.delete(f"/conferences/{cid}/posters", headers=auth_headers(token)).status_code == 204
    labels = _history(client, token, cid)
    assert "Poster deleted" in labels and "All posters cleared" in labels
