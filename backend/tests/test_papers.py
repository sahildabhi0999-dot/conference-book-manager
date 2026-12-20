"""Research-paper upload, extraction, review and tenant-isolation tests."""

from collections.abc import Iterator
from io import BytesIO
from pathlib import Path

import pytest
from docx import Document as DocxDocument
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import (
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
)
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Document, Role
from factories import (
    add_member,
    auth_headers,
    create_conference,
    email_for,
    login,
    register_university,
    university_id_for,
)

DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PDF_TYPE = "application/pdf"


@pytest.fixture()
def paper_storage_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    storage = tmp_path / "paper-files"
    monkeypatch.setenv("PAPER_STORAGE_DIR", str(storage))
    get_settings.cache_clear()
    yield storage
    get_settings.cache_clear()


def _seed_conference(client: TestClient, db: Session, slug: str = "paper-alpha") -> tuple[str, str]:
    token = register_university(client, slug)
    university_id = university_id_for(client, token)
    conference = create_conference(
        db,
        university_id=university_id,
        external_id=f"{slug}-2026",
        title="Paper Import Conference",
    )
    return token, conference.id


def _docx_bytes(*paragraphs: str) -> bytes:
    document = DocxDocument()
    for paragraph in paragraphs:
        document.add_paragraph(paragraph)
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def _pdf_bytes(text: str | None = None, password: str | None = None) -> bytes:
    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    if text is not None:
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        resources = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("ascii"))
        page[NameObject("/Resources")] = resources
        page[NameObject("/Contents")] = writer._add_object(stream)
    if password:
        writer.encrypt(password)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def test_upload_docx_extracts_suggestions_and_saves_reviewed_metadata(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    token, conference_id = _seed_conference(client, db)
    content = _docx_bytes(
        "A Reliable Sample Paper",
        "Ada Example, Lin Example",
        "Department of Computing, Example University",
        "Abstract",
        "This study describes a testable research workflow.",
        "Keywords: systems, networks",
        "1 Introduction",
        "The paper body begins here.",
    )

    response = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("sample.docx", content, DOCX_TYPE)},
    )

    assert response.status_code == 201, response.text
    uploaded = response.json()
    assert uploaded["processing_status"] == "uploaded"
    processing = client.post(
        f"/conferences/{conference_id}/papers/{uploaded['id']}/process",
        headers=auth_headers(token),
    )
    assert processing.status_code == 200, processing.text
    paper = processing.json()
    assert paper["original_filename"] == "sample.docx"
    assert paper["file_size"] == len(content)
    assert paper["content_type"] == DOCX_TYPE
    assert paper["processing_status"] == "needs_review"
    assert paper["extraction_status"] == "complete"
    assert paper["extracted_metadata"]["title"] == "A Reliable Sample Paper"
    assert paper["extracted_metadata"]["authors"] == ["Ada Example", "Lin Example"]
    assert paper["extracted_metadata"]["affiliations"] == [
        "Department of Computing, Example University"
    ]
    assert paper["extracted_metadata"]["abstract"] == (
        "This study describes a testable research workflow."
    )
    assert paper["extracted_metadata"]["keywords"] == ["systems", "networks"]
    assert "The paper body begins here." in paper["extracted_metadata"]["body_text"]
    assert len(list(paper_storage_dir.iterdir())) == 1
    stored_record = db.get(Document, paper["id"])
    assert stored_record is not None
    assert stored_record.storage_key != "sample.docx"
    assert Path(stored_record.storage_key).name == stored_record.storage_key

    original = client.get(
        f"/conferences/{conference_id}/papers/{paper['id']}/file",
        headers=auth_headers(token),
    )
    assert original.status_code == 200, original.text
    assert original.content == content
    assert original.headers["content-type"].startswith(DOCX_TYPE)
    assert original.headers["content-disposition"].startswith("inline;")

    saved = client.patch(
        f"/conferences/{conference_id}/papers/{paper['id']}",
        headers=auth_headers(token),
        json={
            "title": "Corrected Sample Paper",
            "authors": ["Ada Example"],
            "author_emails": ["ada@example.edu"],
            "author_affiliations": ["1"],
            "affiliations": ["Example University"],
            "abstract": "Reviewed abstract.",
            "keywords": ["reviewed"],
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["processing_status"] == "reviewed"
    assert saved.json()["reviewed_metadata"]["title"] == "Corrected Sample Paper"
    assert saved.json()["reviewed_metadata"]["author_emails"] == ["ada@example.edu"]
    assert saved.json()["reviewed_metadata"]["author_affiliations"] == ["1"]

    reloaded = client.get(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
    )
    assert reloaded.status_code == 200
    assert reloaded.json()[0]["reviewed_metadata"]["abstract"] == "Reviewed abstract."


def test_pdf_selectable_text_is_extracted_and_image_only_pdf_is_not_claimed_as_success(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    token, conference_id = _seed_conference(client, db)

    selectable_upload = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("selectable.pdf", _pdf_bytes("Selectable Paper Title"), PDF_TYPE)},
    )
    selectable = client.post(
        f"/conferences/{conference_id}/papers/{selectable_upload.json()['id']}/process",
        headers=auth_headers(token),
    )
    assert selectable.status_code == 200, selectable.text
    assert selectable.json()["extraction_status"] == "complete"
    assert selectable.json()["extracted_metadata"]["title"] == "Selectable Paper Title"

    scanned_upload = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("scanned.pdf", _pdf_bytes(), PDF_TYPE)},
    )
    scanned = client.post(
        f"/conferences/{conference_id}/papers/{scanned_upload.json()['id']}/process",
        headers=auth_headers(token),
    )
    assert scanned.status_code == 200, scanned.text
    assert scanned.json()["processing_status"] == "needs_review"
    assert scanned.json()["extraction_status"] == "no_text"
    assert "scanned or image-only" in scanned.json()["extraction_error"]
    assert scanned.json()["extracted_metadata"]["title"] is None


@pytest.mark.parametrize(
    ("filename", "content", "content_type", "message"),
    [
        ("notes.txt", b"plain text", "text/plain", "Choose a PDF or DOCX"),
        ("empty.pdf", b"", PDF_TYPE, "empty"),
        ("broken.pdf", b"not a PDF", PDF_TYPE, "not a readable PDF"),
        ("broken.docx", b"PK broken", DOCX_TYPE, "damaged"),
    ],
)
def test_invalid_uploads_return_clear_errors_without_creating_records(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
    filename: str,
    content: bytes,
    content_type: str,
    message: str,
) -> None:
    token, conference_id = _seed_conference(client, db)
    response = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": (filename, content, content_type)},
    )

    assert response.status_code == 422
    assert message.casefold() in response.json()["detail"].casefold()
    assert db.query(Document).count() == 0
    assert not paper_storage_dir.exists() or list(paper_storage_dir.iterdir()) == []


def test_upload_size_limit_is_enforced(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token, conference_id = _seed_conference(client, db)
    monkeypatch.setenv("PAPER_MAX_UPLOAD_BYTES", "10")
    get_settings.cache_clear()

    response = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("large.pdf", b"%PDF-" + b"x" * 20, PDF_TYPE)},
    )

    assert response.status_code == 422
    assert "or smaller" in response.json()["detail"]
    assert not paper_storage_dir.exists() or list(paper_storage_dir.iterdir()) == []


def test_malformed_pdf_and_empty_docx_are_reported_as_extraction_results(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    token, conference_id = _seed_conference(client, db)
    malformed_upload = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("malformed.pdf", b"%PDF-1.4\nnot a valid PDF", PDF_TYPE)},
    )
    assert malformed_upload.status_code == 201, malformed_upload.text
    malformed = client.post(
        f"/conferences/{conference_id}/papers/{malformed_upload.json()['id']}/process",
        headers=auth_headers(token),
    )
    assert malformed.status_code == 200
    assert malformed.json()["processing_status"] == "failed"
    assert malformed.json()["extraction_status"] == "failed"
    assert "could not extract text" in malformed.json()["extraction_error"]

    empty_docx_upload = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("empty.docx", _docx_bytes(), DOCX_TYPE)},
    )
    assert empty_docx_upload.status_code == 201
    empty_docx = client.post(
        f"/conferences/{conference_id}/papers/{empty_docx_upload.json()['id']}/process",
        headers=auth_headers(token),
    )
    assert empty_docx.status_code == 200
    assert empty_docx.json()["processing_status"] == "needs_review"
    assert empty_docx.json()["extraction_status"] == "no_text"
    assert empty_docx.json()["extraction_error"] == "No readable text was found in this DOCX document."


def test_failed_pdf_extraction_can_be_retried_without_losing_the_record(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    token, conference_id = _seed_conference(client, db)
    encrypted_upload = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("encrypted.pdf", _pdf_bytes("Private Paper", "secret"), PDF_TYPE)},
    )
    encrypted = client.post(
        f"/conferences/{conference_id}/papers/{encrypted_upload.json()['id']}/process",
        headers=auth_headers(token),
    )
    assert encrypted.status_code == 200, encrypted.text
    assert encrypted.json()["processing_status"] == "failed"
    assert encrypted.json()["extraction_status"] == "failed"
    assert "password protected" in encrypted.json()["extraction_error"]

    retried = client.post(
        f"/conferences/{conference_id}/papers/{encrypted.json()['id']}/retry",
        headers=auth_headers(token),
    )
    assert retried.status_code == 200
    assert retried.json()["processing_status"] == "failed"


def test_paper_permissions_follow_the_matrix_and_are_tenant_scoped(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    owner_token, alpha_conference_id = _seed_conference(client, db, "paper-alpha")
    beta_token, beta_conference_id = _seed_conference(client, db, "paper-beta")
    paper = client.post(
        f"/conferences/{alpha_conference_id}/papers",
        headers=auth_headers(owner_token),
        files={"file": ("paper.docx", _docx_bytes("A Paper"), DOCX_TYPE)},
    )
    assert paper.status_code == 201

    assert client.get(
        f"/conferences/{alpha_conference_id}/papers",
        headers=auth_headers(beta_token),
    ).status_code == 404
    assert client.get(
        f"/conferences/{beta_conference_id}/papers/{paper.json()['id']}",
        headers=auth_headers(beta_token),
    ).status_code == 404
    assert client.patch(
        f"/conferences/{alpha_conference_id}/papers/{paper.json()['id']}",
        headers=auth_headers(beta_token),
        json={"title": "Attempt", "authors": [], "affiliations": [], "abstract": "", "keywords": []},
    ).status_code == 404
    assert client.delete(
        f"/conferences/{alpha_conference_id}/papers/{paper.json()['id']}",
        headers=auth_headers(beta_token),
    ).status_code == 404
    assert client.get(f"/conferences/{alpha_conference_id}/papers").status_code == 401

    university_id = university_id_for(client, owner_token)
    add_member(
        db,
        university_id=university_id,
        slug="paper-alpha",
        role=Role.EDITOR,
        local="editor",
    )
    editor_token = login(client, email_for("paper-alpha", "editor"))
    add_member(db, university_id=university_id, slug="paper-alpha", role=Role.VIEWER, local="viewer")
    viewer_token = login(client, email_for("paper-alpha", "viewer"))
    paper_url = f"/conferences/{alpha_conference_id}/papers/{paper.json()['id']}"
    # Approved permission matrix: every member reads papers; editors change them; only owners delete.
    for token in (editor_token, viewer_token):
        assert client.get(f"/conferences/{alpha_conference_id}/papers", headers=auth_headers(token)).status_code == 200
        assert client.get(f"{paper_url}/file", headers=auth_headers(token)).status_code == 200
    review = {"title": "Edited", "authors": [], "affiliations": [], "abstract": "", "keywords": []}
    assert client.patch(paper_url, headers=auth_headers(editor_token), json=review).status_code == 200
    assert client.patch(paper_url, headers=auth_headers(viewer_token), json=review).status_code == 403
    assert client.post(
        f"/conferences/{alpha_conference_id}/papers", headers=auth_headers(viewer_token), files={"file": ("v.pdf", _pdf_bytes("V"), PDF_TYPE)}
    ).status_code == 403
    assert client.delete(paper_url, headers=auth_headers(editor_token)).status_code == 403
    assert client.delete(paper_url, headers=auth_headers(viewer_token)).status_code == 403


def test_delete_removes_only_the_owned_paper_and_file(
    client: TestClient,
    db: Session,
    paper_storage_dir: Path,
) -> None:
    token, conference_id = _seed_conference(client, db)
    uploaded = client.post(
        f"/conferences/{conference_id}/papers",
        headers=auth_headers(token),
        files={"file": ("..\\..\\private.docx", _docx_bytes("A Paper"), DOCX_TYPE)},
    )
    assert uploaded.status_code == 201
    paper_id = uploaded.json()["id"]
    record = db.get(Document, paper_id)
    assert record is not None
    storage_key = record.storage_key
    assert record.original_filename == "private.docx"
    stored_file = paper_storage_dir / storage_key
    assert stored_file.is_file()

    response = client.delete(
        f"/conferences/{conference_id}/papers/{paper_id}",
        headers=auth_headers(token),
    )
    assert response.status_code == 204
    assert db.get(Document, paper_id) is None
    assert not stored_file.exists()


def test_finalize_requires_review_and_editing_reopens(client: TestClient, db: Session, paper_storage_dir: Path) -> None:
    token, conference_id = _seed_conference(client, db, "paper-final")
    headers = auth_headers(token)
    uploaded = client.post(
        f"/conferences/{conference_id}/papers", headers=headers,
        files={"file": ("a.pdf", _pdf_bytes("Final Paper"), PDF_TYPE)},
    ).json()
    base = f"/conferences/{conference_id}/papers/{uploaded['id']}"
    early = client.post(f"{base}/finalize", headers=headers)
    assert early.status_code == 409
    review = {"title": "Final Paper", "authors": ["Ada"], "author_emails": [], "author_affiliations": [], "affiliations": [], "abstract": "", "keywords": []}
    assert client.patch(base, headers=headers, json=review).json()["processing_status"] == "reviewed"
    finalized = client.post(f"{base}/finalize", headers=headers)
    assert finalized.status_code == 200 and finalized.json()["processing_status"] == "finalized"
    assert client.patch(base, headers=headers, json=review).json()["processing_status"] == "reviewed"
