"""Tests for conference front matter endpoints."""

from io import BytesIO

from PIL import Image

from docx import Document as WordDocument
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditEvent, Role
from factories import (
    add_member,
    auth_headers,
    create_conference,
    email_for,
    login,
    register_university,
    university_id_for,
)


def _seed(client: TestClient, db: Session) -> dict[str, object]:
    alpha_token = register_university(client, "alpha")
    beta_token = register_university(client, "beta")
    alpha_id = university_id_for(client, alpha_token)
    beta_id = university_id_for(client, beta_token)

    add_member(
        db,
        university_id=alpha_id,
        slug="alpha",
        role=Role.EDITOR,
        local="editor",
    )
    editor_token = login(client, email_for("alpha", "editor"))

    alpha_conf = create_conference(
        db,
        university_id=alpha_id,
        external_id="alpha-conf-1",
        title="International Conference on Computing and Information Technology",
        year=2026,
    )
    alpha_conf.source_payload = {
        "organization": "Global Institute of Technology",
        "location": "Pune, India",
        "dates": "14–16 November 2026",
    }
    db.commit()
    db.refresh(alpha_conf)

    beta_conf = create_conference(
        db,
        university_id=beta_id,
        external_id="beta-conf-1",
        title="Beta Conference",
        year=2025,
    )

    return {
        "alpha_token": alpha_token,
        "beta_token": beta_token,
        "editor_token": editor_token,
        "alpha_conf_id": alpha_conf.id,
        "beta_conf_id": beta_conf.id,
    }


def test_front_matter_requires_authentication(client: TestClient, db: Session) -> None:
    seeded = _seed(client, db)
    conf_id = seeded["alpha_conf_id"]

    res = client.get(f"/conferences/{conf_id}/front-matter")
    assert res.status_code == 401

    res = client.put(f"/conferences/{conf_id}/front-matter", json={"meta": {}, "fm": {}})
    assert res.status_code == 401


def test_front_matter_cross_tenant_isolation(client: TestClient, db: Session) -> None:
    seeded = _seed(client, db)
    beta_conf_id = seeded["beta_conf_id"]

    # Alpha cannot access Beta's conference front matter
    res = client.get(
        f"/conferences/{beta_conf_id}/front-matter",
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert res.status_code == 404

    res = client.put(
        f"/conferences/{beta_conf_id}/front-matter",
        json={"meta": {}, "fm": {}},
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert res.status_code == 404


def test_front_matter_get_default(client: TestClient, db: Session) -> None:
    seeded = _seed(client, db)
    conf_id = seeded["alpha_conf_id"]

    res = client.get(
        f"/conferences/{conf_id}/front-matter",
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert res.status_code == 200
    data = res.json()

    assert data["meta"]["name"] == "International Conference on Computing and Information Technology"
    assert data["meta"]["yearEd"] == "2026"
    assert data["meta"]["venue"] == "Pune, India"
    assert data["fm"]["cover"]["title"] == "International Conference on Computing and Information Technology"
    assert data["fm"]["cover"]["year"] == "2026"
    assert data["fm"]["cover"]["org"] == "Global Institute of Technology"
    assert data["fm"]["title"]["pre"] == "Proceedings of the"
    # Nothing is invented: committee and preface start empty until the editors fill them in.
    assert data["fm"]["org"]["text"] == ""
    assert data["fm"]["tpc"]["text"] == ""
    assert data["fm"]["preface"]["text"] == ""
    assert "Contents" in data["fm"]["toc"]["heading"]


def test_front_matter_owner_save_and_persistence(client: TestClient, db: Session) -> None:
    seeded = _seed(client, db)
    conf_id = seeded["alpha_conf_id"]

    # First fetch default
    get_res = client.get(
        f"/conferences/{conf_id}/front-matter",
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert get_res.status_code == 200
    payload = get_res.json()

    # Modify some fields
    payload["meta"]["isbn"] = "978-93-5678-123-4"
    payload["meta"]["editors"] = "Dr. Kiran Bhosale, Dr. Priya Raman and Prof. Anil Joshi"
    payload["fm"]["cover"]["title"] = "Custom Cover Title 2026"
    payload["fm"]["toc"]["heading"] = "Table of Contents"
    payload["fm"]["toc"]["ovr"] = {"1": "Customized Paper 01 Title"}

    # Save
    put_res = client.put(
        f"/conferences/{conf_id}/front-matter",
        json={"meta": payload["meta"], "fm": payload["fm"]},
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert put_res.status_code == 200
    saved = put_res.json()
    assert saved["meta"]["isbn"] == "978-93-5678-123-4"
    assert saved["fm"]["cover"]["title"] == "Custom Cover Title 2026"
    assert saved["fm"]["toc"]["ovr"] == {"1": "Customized Paper 01 Title"}

    # Verify reload returns updated data
    get_res2 = client.get(
        f"/conferences/{conf_id}/front-matter",
        headers=auth_headers(seeded["alpha_token"]),
    )
    assert get_res2.status_code == 200
    reloaded = get_res2.json()
    assert reloaded["meta"]["isbn"] == "978-93-5678-123-4"
    assert reloaded["fm"]["cover"]["title"] == "Custom Cover Title 2026"
    assert reloaded["fm"]["toc"]["heading"] == "Table of Contents"
    assert reloaded["fm"]["toc"]["ovr"] == {"1": "Customized Paper 01 Title"}

    # Verify audit event was logged
    audit = db.scalar(
        select(AuditEvent).where(
            AuditEvent.action == "update_front_matter",
            AuditEvent.entity_id == conf_id,
        )
    )
    assert audit is not None


def test_front_matter_editor_updates_but_viewer_cannot(client: TestClient, db: Session) -> None:
    """Approved permission matrix: editors edit front matter; viewers only read it."""
    seeded = _seed(client, db)
    conf_id = seeded["alpha_conf_id"]
    current = client.get(f"/conferences/{conf_id}/front-matter", headers=auth_headers(seeded["editor_token"]))
    assert current.status_code == 200
    body = {"meta": current.json()["meta"], "fm": current.json()["fm"]}
    assert client.put(f"/conferences/{conf_id}/front-matter", json=body, headers=auth_headers(seeded["editor_token"])).status_code == 200

    add_member(db, university_id=university_id_for(client, seeded["alpha_token"]), slug="alpha", role=Role.VIEWER, local="viewer")
    viewer = login(client, email_for("alpha", "viewer"))
    assert client.get(f"/conferences/{conf_id}/front-matter", headers=auth_headers(viewer)).status_code == 200
    assert client.put(f"/conferences/{conf_id}/front-matter", json=body, headers=auth_headers(viewer)).status_code == 403


def _docx_bytes(*lines: str) -> bytes:
    document = WordDocument()
    for line in lines:
        document.add_paragraph(line)
    result = BytesIO()
    document.save(result)
    return result.getvalue()


def test_front_matter_section_imports_are_isolated_and_persisted(client: TestClient, db: Session) -> None:
    seeded = _seed(client, db)
    conference_id = seeded["alpha_conf_id"]
    headers = auth_headers(seeded["alpha_token"])
    fixtures = {
        "cover": ("Cover only", "2026", "Cover University"),
        "title": ("Proceedings", "Title only", "2026", "Edited by Test"),
        "committee": ("Organizing Committee", "Ada Lovelace | Chair"),
        "preface": ("This preface belongs only to this section.",),
    }
    for section, lines in fixtures.items():
        response = client.post(
            f"/conferences/{conference_id}/front-matter/import/{section}",
            headers=headers,
            files={"file": (f"{section}.docx", _docx_bytes(*lines), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
        )
        assert response.status_code == 200, response.text

    loaded = client.get(f"/conferences/{conference_id}/front-matter", headers=headers)
    assert loaded.status_code == 200
    data = loaded.json()
    assert data["fm"]["cover"]["title"] == "Cover only"
    assert data["fm"]["title"]["title"] == "Title only"
    assert "Ada Lovelace" in data["fm"]["org"]["text"]
    assert data["fm"]["preface"]["text"] == "This preface belongs only to this section."
    assert set(data["fm"]["imported_sections"]) == set(fixtures)

    png = _real_png()  # a real, decodable PNG: uploads are now fully decoded (SEC-002)
    upload = client.post(
        f"/conferences/{conference_id}/front-matter/committee-image",
        headers=headers,
        files={"file": ("committee.png", png, "image/png")},
    )
    assert upload.status_code == 200, upload.text
    asset_id = upload.json()["id"]
    reloaded = client.get(f"/conferences/{conference_id}/front-matter", headers=headers).json()
    assert reloaded["fm"]["committee_image_enabled"] is True
    assert any(asset["id"] == asset_id for asset in reloaded["assets"])
    assert client.delete(f"/conferences/{conference_id}/front-matter/committee-image", headers=headers).status_code == 204
    assert client.get(f"/conferences/{conference_id}/front-matter", headers=headers).json()["fm"]["committee_image_enabled"] is False


def _real_png() -> bytes:
    output = BytesIO()
    Image.new("RGB", (40, 30), (200, 120, 40)).save(output, format="PNG")
    return output.getvalue()


def test_new_book_front_matter_invents_nothing(client: TestClient, db: Session) -> None:
    """A conference with no source details gets empty fields, never sample people or places."""
    token = register_university(client, "plain")
    conference = create_conference(db, university_id=university_id_for(client, token), external_id="plain-1", title="Plain Conference")
    for book_type in ("research-paper", "poster"):
        res = client.get(f"/conferences/{conference.id}/front-matter?book_type={book_type}", headers=auth_headers(token))
        assert res.status_code == 200
        data = res.json()
        assert data["meta"]["publisher"] == data["meta"]["venue"] == data["meta"]["date"] == ""
        assert data["fm"]["cover"] == {"title": "Plain Conference", "year": "2026", "org": ""}
        assert data["fm"]["title"]["by"] == data["fm"]["title"]["org"] == ""
        assert data["fm"]["org"]["text"] == data["fm"]["tpc"]["text"] == data["fm"]["preface"]["text"] == ""
        for invented in ("Pune", "Global Institute", "Deshpande", "first edition", "Computer Engineering"):
            assert invented not in res.text


def test_committee_image_can_be_replaced_and_removed_without_leaving_files(client: TestClient, db: Session, tmp_path, monkeypatch) -> None:
    from app.config import get_settings

    monkeypatch.setenv("PAPER_STORAGE_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    token = register_university(client, "committee")
    conference = create_conference(db, university_id=university_id_for(client, token), external_id="committee-1")
    url = f"/conferences/{conference.id}/front-matter/committee-image"
    stored = lambda: sorted(p.name for p in (tmp_path / "files").rglob("*") if p.is_file())  # noqa: E731
    first = client.post(url, headers=auth_headers(token), files={"file": ("a.png", _real_png(), "image/png")})
    assert first.status_code == 200, first.text
    assert len(stored()) == 1
    second = client.post(url, headers=auth_headers(token), files={"file": ("b.png", _real_png(), "image/png")})
    assert second.status_code == 200, second.text  # replacing reuses the same slot
    assert len(stored()) == 1  # the replaced file is removed
    assets = client.get(f"/conferences/{conference.id}/front-matter", headers=auth_headers(token)).json()["assets"]
    assert [a["original_filename"] for a in assets] == ["b.png"]
    assert client.delete(url, headers=auth_headers(token)).status_code == 204
    assert stored() == []
    get_settings.cache_clear()
