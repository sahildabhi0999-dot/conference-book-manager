"""Server-side Poster Book PDF: generation, storage, downloads, roles, tenancy, History.

NOTE: written against the project's existing fixtures; not executed in the authoring sandbox.
The PDF renderer itself is covered by tests/test_poster_book_pdf.py, which has no web dependencies.
"""

from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Document, Role
from factories import add_member, auth_headers, email_for, login, register_university, university_id_for
from test_poster_imports_api import _base, _seed, _stage, storage  # noqa: F401  (storage is a fixture)


def _poster_book(client: TestClient, db: Session, slug: str = "gen-a") -> tuple[str, str]:
    token, conference_id = _seed(client, db, slug)
    batch = _stage(client, token, conference_id)
    assert client.post(f"{_base(conference_id)}/{batch}/commit", headers=auth_headers(token)).status_code == 201
    return token, conference_id


def _generate(client: TestClient, token: str, conference_id: str, **body):
    return client.post(f"/conferences/{conference_id}/books/poster/generate", headers=auth_headers(token), json=body)


def test_generate_stores_a_real_pdf_that_can_be_downloaded(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    created = _generate(client, token, cid)
    assert created.status_code == 201, created.text
    info = created.json()
    assert info["book_type"] == "poster" and info["page_count"] % 2 == 0 and info["size_bytes"] > 1000

    listed = client.get(f"/conferences/{cid}/downloads", headers=auth_headers(token)).json()
    assert [item["id"] for item in listed] == [info["id"]]

    file = client.get(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(token))
    assert file.status_code == 200 and file.headers["content-type"] == "application/pdf"
    assert file.content.startswith(b"%PDF")
    assert len(PdfReader(BytesIO(file.content)).pages) == info["page_count"]


def test_posters_only_option_makes_two_pages_per_poster(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    info = _generate(client, token, cid, include_front_matter=False, include_covers=False).json()
    assert info["page_count"] == 4  # two posters, an image page and an information page each


def test_nothing_is_generated_without_posters(client, db, storage) -> None:
    token, cid = _seed(client, db, "gen-empty")
    assert _generate(client, token, cid).status_code == 409


def test_a_missing_image_file_stops_generation_with_a_clear_message(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    for path in storage.rglob("*"):
        if path.is_file() and path.suffix in (".png", ".jpg"):
            path.unlink()
    response = _generate(client, token, cid)
    assert response.status_code == 409 and "missing" in response.json()["detail"]
    assert client.get(f"/conferences/{cid}/downloads", headers=auth_headers(token)).json() == []


def test_only_the_owner_generates_but_every_member_can_download(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    add_member(db, university_id=university_id_for(client, token), slug="gen-a", role=Role.VIEWER, local="viewer")
    viewer = login(client, email_for("gen-a", "viewer"))
    assert _generate(client, viewer, cid).status_code == 403

    info = _generate(client, token, cid).json()
    assert client.get(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(viewer)).status_code == 200
    assert client.delete(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(viewer)).status_code == 403


def test_another_university_cannot_see_or_download_the_file(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    info = _generate(client, token, cid).json()
    other = register_university(client, "gen-b")
    assert client.get(f"/conferences/{cid}/downloads", headers=auth_headers(other)).status_code == 404
    assert client.get(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(other)).status_code == 404


def test_history_records_the_generation_and_lists_the_download(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    info = _generate(client, token, cid).json()
    history = client.get(f"/conferences/{cid}/history", params={"book_type": "poster"}, headers=auth_headers(token)).json()
    assert any(event["label"] == "Book PDF generated" for event in history["events"])
    assert [item["id"] for item in history["downloads"]] == [info["id"]]


def test_only_the_newest_files_are_kept(client, db, storage, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GENERATED_KEEP_COUNT", "2")
    get_settings.cache_clear()
    token, cid = _poster_book(client, db)
    ids = [_generate(client, token, cid).json()["id"] for _ in range(3)]
    kept = [item["id"] for item in client.get(f"/conferences/{cid}/downloads", headers=auth_headers(token)).json()]
    assert len(kept) == 2 and ids[0] not in kept
    assert len(list((storage / "generated").rglob("*.pdf"))) == 2


def test_deleting_a_download_removes_the_file(client, db, storage) -> None:
    token, cid = _poster_book(client, db)
    info = _generate(client, token, cid).json()
    assert client.delete(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(token)).status_code == 204
    assert client.get(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(token)).status_code == 404
    assert list((storage / "generated").rglob("*.pdf")) == []


# ---------------------------------------------------------------- Research Paper Book

from test_papers import DOCX_TYPE, _docx_bytes, _pdf_bytes, _seed_conference, paper_storage_dir  # noqa: E402,F401


def _upload_papers(client: TestClient, token: str, conference_id: str) -> list[str]:
    ids = []
    for name, content, content_type in (
        ("alpha.pdf", _pdf_bytes("Alpha original page text"), "application/pdf"),
        ("beta.docx", _docx_bytes("Beta Typeset Paper", "Ada Example", "Department of Computing", "Abstract", "A short abstract.", "1 Introduction", "Body text of the beta paper."), DOCX_TYPE),
    ):
        uploaded = client.post(f"/conferences/{conference_id}/papers", headers=auth_headers(token), files={"file": (name, content, content_type)})
        assert uploaded.status_code == 201, uploaded.text
        paper_id = uploaded.json()["id"]
        assert client.post(f"/conferences/{conference_id}/papers/{paper_id}/process", headers=auth_headers(token)).status_code == 200
        ids.append(paper_id)
    return ids


def _generate_research(client: TestClient, token: str, conference_id: str, **body):
    return client.post(f"/conferences/{conference_id}/books/research-paper/generate", headers=auth_headers(token), json=body)


def test_research_book_combines_original_pdf_pages_and_typeset_word_papers(client, db, paper_storage_dir) -> None:
    token, cid = _seed_conference(client, db, "gen-research")
    _upload_papers(client, token, cid)
    created = _generate_research(client, token, cid)
    assert created.status_code == 201, created.text
    info = created.json()
    assert info["book_type"] == "research-paper" and info["page_count"] % 2 == 0 and info["warnings"] == []

    file = client.get(f"/conferences/{cid}/downloads/{info['id']}", headers=auth_headers(token))
    reader = PdfReader(BytesIO(file.content))
    assert len(reader.pages) == info["page_count"]
    text = " ".join(page.extract_text() for page in reader.pages)
    assert "Alpha original page text" in text  # the uploaded PDF's own page, unchanged
    assert "Beta Typeset Paper" in text and "Body text of the beta paper" in text  # the Word paper, typeset


def test_research_book_needs_papers(client, db, paper_storage_dir) -> None:
    token, cid = _seed_conference(client, db, "gen-research-empty")
    assert _generate_research(client, token, cid).status_code == 409


def test_research_book_stops_when_a_paper_file_is_missing(client, db, paper_storage_dir) -> None:
    token, cid = _seed_conference(client, db, "gen-research-missing")
    _upload_papers(client, token, cid)
    for path in paper_storage_dir.rglob("*"):
        if path.is_file():
            path.unlink()
    response = _generate_research(client, token, cid)
    assert response.status_code == 409 and "missing" in response.json()["detail"]


def test_unknown_book_type_is_not_found(client, db, paper_storage_dir) -> None:
    token, cid = _seed_conference(client, db, "gen-research-type")
    assert client.post(f"/conferences/{cid}/books/magazine/generate", headers=auth_headers(token), json={}).status_code == 404


def test_a_second_concurrent_generation_is_refused_with_retry_after(client, db, storage, monkeypatch) -> None:
    """Only GENERATE_MAX_CONCURRENT books are built at once; the next request gets a clear 503."""
    import threading

    from app import book_generation

    token, conference_id = _poster_book(client, db, "gen-busy")
    held = threading.BoundedSemaphore(1)
    held.acquire()  # simulate a book that is already being generated
    monkeypatch.setattr(book_generation, "_generation_slots", held)
    monkeypatch.setenv("GENERATE_WAIT_SECONDS", "0")
    from app.config import get_settings

    get_settings.cache_clear()
    busy = client.post(f"/conferences/{conference_id}/books/poster/generate", headers=auth_headers(token), json={})
    assert busy.status_code == 503 and busy.headers["retry-after"] == "30"
    held.release()
    done = client.post(f"/conferences/{conference_id}/books/poster/generate", headers=auth_headers(token), json={})
    assert done.status_code == 201, done.text


def test_generation_warns_about_unreadable_posters_and_old_sample_front_matter(client, db, storage) -> None:
    token, cid = _poster_book(client, db, "gen-warn")
    headers = auth_headers(token)
    # Damage one stored poster image after import (as an older import, or disk damage, could leave it).
    first = client.get(f"/conferences/{cid}/posters", headers=headers).json()[0]
    from app.models import Document

    stored = db.get(Document, first["id"])
    (storage / stored.storage_key).write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
    # Front matter saved by an older version still holds the invented sample committee.
    fm = client.get(f"/conferences/{cid}/front-matter?book_type=poster", headers=headers).json()
    fm["fm"]["org"]["text"] = "# Patron\nProf. Leena Deshpande | Director"
    saved = client.put(f"/conferences/{cid}/front-matter?book_type=poster", headers=headers, json={"meta": fm["meta"], "fm": fm["fm"]})
    assert saved.status_code == 200, saved.text

    created = _generate(client, token, cid)
    assert created.status_code == 201, created.text
    warnings = created.json()["warnings"]
    assert any("sample text" in w and "organizing committee" in w for w in warnings)
    assert any("could not be read" in w for w in warnings)
