from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.config import get_settings
from app.models import Document, Role
from factories import add_member, auth_headers, create_conference, email_for, login, register_university, university_id_for


@pytest.fixture
def logo_storage_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("PAPER_STORAGE_DIR", str(tmp_path))
    monkeypatch.setenv("HEADER_LOGO_MAX_UPLOAD_BYTES", str(5 * 1024 * 1024))
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


def image_bytes(image_format: str, color: tuple[int, int, int]) -> bytes:
    output = BytesIO()
    Image.new("RGB", (12, 8), color).save(output, format=image_format)
    return output.getvalue()


def test_template_saves_and_reloads_per_book(client: TestClient, db: Session):
    owner = register_university(client, "template")
    university_id = university_id_for(client, owner)
    conference = create_conference(db, university_id=university_id, external_id="template-1", title="Template Conference", year=2026)
    add_member(db, university_id=university_id, slug="template", role=Role.EDITOR, local="editor")
    editor = login(client, email_for("template", "editor"))
    headers = auth_headers(owner)
    settings = client.get(f"/conferences/{conference.id}/formatting-template", headers=headers).json()["settings"]
    assert settings["header_conf"] == "Template Conference"
    settings["page_top"] = 24
    settings["footer_position"] = "center"
    settings["paper_title_size"] = 24
    settings["paper_body_size"] = 11
    settings["cover_title_size"] = 34
    settings["cover_text_align"] = "left"
    saved = client.put(
        f"/conferences/{conference.id}/formatting-template",
        json=settings,
        headers=headers,
    )
    assert saved.status_code == 200
    reloaded = client.get(
        f"/conferences/{conference.id}/formatting-template",
        headers=headers,
    ).json()["settings"]
    assert reloaded["page_top"] == 24
    assert reloaded["paper_title_size"] == 24
    assert reloaded["paper_body_size"] == 11
    assert reloaded["cover_title_size"] == 34
    assert reloaded["cover_text_align"] == "left"
    assert client.put(f"/conferences/{conference.id}/formatting-template", json={**settings, "page_top": 100}, headers=headers).status_code == 422
    assert client.put(
        f"/conferences/{conference.id}/formatting-template",
        json={**settings, "paper_body_size": 20},
        headers=headers,
    ).status_code == 422
    # Approved permission matrix: editors edit templates; viewers cannot.
    assert client.put(f"/conferences/{conference.id}/formatting-template", json=settings, headers=auth_headers(editor)).status_code == 200
    add_member(db, university_id=university_id, slug="template", role=Role.VIEWER, local="viewer")
    viewer = login(client, email_for("template", "viewer"))
    assert client.put(f"/conferences/{conference.id}/formatting-template", json=settings, headers=auth_headers(viewer)).status_code == 403


def test_template_cover_image_lifecycle(client: TestClient, db: Session):
    owner = register_university(client, "cover")
    university_id = university_id_for(client, owner)
    conference = create_conference(db, university_id=university_id, external_id="cover-1")
    headers = auth_headers(owner)
    png = image_bytes("PNG", (10, 20, 30))  # a real, decodable PNG: uploads are now fully decoded (SEC-002)
    bad = client.post(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers, files={"file": ("bad.txt", b"not an image", "text/plain")})
    assert bad.status_code == 422
    uploaded = client.post(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers, files={"file": ("cover.png", png, "image/png")})
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["settings"]["cover_image_name"] == "cover.png"
    retrieved = client.get(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers)
    assert retrieved.status_code == 200 and retrieved.content == png
    # Move and zoom the picture, as the cover editor does; out-of-range values are refused.
    adjusted = {**uploaded.json()["settings"], "cover_image_x": 12.5, "cover_image_y": 80, "cover_image_zoom": 165}
    saved = client.put(f"/conferences/{conference.id}/formatting-template", json=adjusted, headers=headers)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["settings"]["cover_image_x"], saved.json()["settings"]["cover_image_y"], saved.json()["settings"]["cover_image_zoom"]) == (12.5, 80, 165)
    for bad_value in ({"cover_image_zoom": 50}, {"cover_image_zoom": 500}, {"cover_image_x": 101}, {"cover_image_y": -1}):
        assert client.put(f"/conferences/{conference.id}/formatting-template", json={**adjusted, **bad_value}, headers=headers).status_code == 422
    replaced = client.post(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers, files={"file": ("cover-2.png", png, "image/png")})
    assert replaced.status_code == 200 and replaced.json()["settings"]["cover_image_name"] == "cover-2.png"
    # A new picture starts centred and unzoomed.
    assert (replaced.json()["settings"]["cover_image_x"], replaced.json()["settings"]["cover_image_y"], replaced.json()["settings"]["cover_image_zoom"]) == (50, 50, 100)
    assert client.delete(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers).status_code == 204
    assert client.get(f"/conferences/{conference.id}/formatting-template/cover-image", headers=headers).status_code == 404


def test_header_logo_slots_validate_persist_replace_and_remove(
    client: TestClient,
    db: Session,
    logo_storage_dir: Path,
):
    owner = register_university(client, "header-logo")
    university_id = university_id_for(client, owner)
    conference = create_conference(
        db, university_id=university_id, external_id="header-logo-1"
    )
    headers = auth_headers(owner)
    png = image_bytes("PNG", (20, 80, 140))
    uploaded = client.post(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
        files={"file": ("left.png", png, "image/png")},
    )
    assert uploaded.status_code == 200, uploaded.text
    settings = uploaded.json()["settings"]
    old_id = settings["header_left_logo_asset_id"]
    assert settings["header_left_logo_asset_name"] == "left.png"
    retrieved = client.get(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
    )
    assert retrieved.status_code == 200
    Image.open(BytesIO(retrieved.content)).verify()

    invalid_images = [
        ("corrupt.png", b"\x89PNG\r\n\x1a\nnot a complete png", "image/png"),
        ("unsupported.gif", b"GIF89a\x01\x00\x01\x00", "image/gif"),
        ("too-large.png", b"\x89PNG\r\n\x1a\n" + b"x" * (5 * 1024 * 1024), "image/png"),
    ]
    for filename, content, content_type in invalid_images:
        rejected = client.post(
            f"/conferences/{conference.id}/formatting-template/header-logo/left",
            headers=headers,
            files={"file": (filename, content, content_type)},
        )
        assert rejected.status_code == 422
    assert client.get(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
    ).content == retrieved.content

    old_asset = db.scalar(select(Document).where(Document.id == old_id))
    assert old_asset is not None
    old_file = logo_storage_dir / "front-matter-assets" / old_asset.storage_key
    jpg = image_bytes("JPEG", (160, 40, 30))
    replaced = client.post(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
        files={"file": ("replacement.jpg", jpg, "image/jpeg")},
    )
    assert replaced.status_code == 200, replaced.text
    settings = replaced.json()["settings"]
    assert settings["header_left_logo_asset_id"] != old_id
    assert old_file.exists() is False
    replacement_asset = db.scalar(
        select(Document).where(
            Document.id == settings["header_left_logo_asset_id"]
        )
    )
    assert replacement_asset is not None
    replacement_file = (
        logo_storage_dir / "front-matter-assets" / replacement_asset.storage_key
    )
    assert client.get(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
    ).headers["content-type"] == "image/jpeg"

    center = client.post(
        f"/conferences/{conference.id}/formatting-template/header-logo/center",
        headers=headers,
        files={"file": ("center.png", png, "image/png")},
    )
    assert center.status_code == 200
    assert center.json()["settings"]["header_center_logo_asset_name"] == "center.png"
    assert client.delete(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
    ).status_code == 204
    assert replacement_file.exists() is False
    settings = client.get(
        f"/conferences/{conference.id}/formatting-template",
        headers=headers,
    ).json()["settings"]
    assert settings["header_left_logo_asset_id"] is None
    assert settings["header_center_logo_asset_id"] is not None
    assert client.get(
        f"/conferences/{conference.id}/formatting-template/header-logo/left",
        headers=headers,
    ).status_code == 404