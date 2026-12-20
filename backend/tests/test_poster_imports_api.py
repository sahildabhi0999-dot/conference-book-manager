"""Poster import endpoints: staging, validation, all-or-nothing commit, tenancy, roles.

NOTE: written against the project's existing fixtures; not executed in the authoring sandbox."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import AuditEvent, Document, Role
from factories import add_member, auth_headers, create_conference, email_for, login, register_university, university_id_for
from test_poster_staging import jpeg, png

CSV = (
    "title,authors,filename,page,abstract,department\n"
    "Alpha,A. One,a.png,1,Abs A,Physics\n"
    "Beta,B. Two,b.jpg,2,,Chemistry\n"
)


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    root = tmp_path / "files"
    monkeypatch.setenv("PAPER_STORAGE_DIR", str(root))
    get_settings.cache_clear()
    yield root
    get_settings.cache_clear()


def _seed(client: TestClient, db: Session, slug: str = "poster-a") -> tuple[str, str]:
    token = register_university(client, slug)
    conference = create_conference(db, university_id=university_id_for(client, token), external_id=f"{slug}-1", title="Conf")
    return token, conference.id


def _base(conference_id: str) -> str:
    return f"/conferences/{conference_id}/poster-imports"


def _stage(client: TestClient, token: str, conference_id: str, csv: str = CSV, images=None) -> str:
    headers = auth_headers(token)
    batch = client.post(_base(conference_id), headers=headers).json()["batch_id"]
    images = images if images is not None else [("a.png", png()), ("b.jpg", jpeg())]
    client.post(
        f"{_base(conference_id)}/{batch}/images",
        headers=headers,
        files=[("files", (name, data, "application/octet-stream")) for name, data in images],
    )
    client.post(f"{_base(conference_id)}/{batch}/csv", headers=headers, files={"file": ("p.csv", csv.encode(), "text/csv")})
    return batch


def test_happy_path_commits_posters_and_serves_images(client, db, storage) -> None:
    token, cid = _seed(client, db)
    batch = _stage(client, token, cid)
    headers = auth_headers(token)

    status = client.get(f"{_base(cid)}/{batch}", headers=headers).json()
    assert status["report"]["summary"]["can_import"] is True

    response = client.post(f"{_base(cid)}/{batch}/commit", headers=headers)
    assert response.status_code == 201
    assert response.json()["summary"]["posters_created"] == 2

    posters = client.get(f"/conferences/{cid}/posters", headers=headers).json()
    assert [p["title"] for p in posters] == ["Alpha", "Beta"]
    assert posters[0]["page"] == 1 and posters[1]["department"] == "Chemistry"
    image = client.get(f"/conferences/{cid}/posters/{posters[0]['id']}/image", headers=headers)
    assert image.status_code == 200 and image.headers["content-type"] == "image/png"
    assert db.scalar(select(func.count()).select_from(AuditEvent).where(AuditEvent.action == "poster_import.commit")) == 1
    assert not (storage / "poster-staging" / batch).exists()


def test_invalid_import_writes_nothing(client, db, storage) -> None:
    token, cid = _seed(client, db)
    batch = _stage(client, token, cid, images=[("a.png", png())])  # b.jpg missing

    response = client.post(f"{_base(cid)}/{batch}/commit", headers=auth_headers(token))

    assert response.status_code == 422
    assert response.json()["detail"]["report"]["errors"][0]["code"] == "image_not_uploaded"
    assert db.scalar(select(func.count()).select_from(Document).where(Document.kind == "poster")) == 0
    assert not (storage / "posters").exists() or not any((storage / "posters").iterdir())


def test_bad_image_files_are_reported_individually(client, db, storage) -> None:
    token, cid = _seed(client, db)
    headers = auth_headers(token)
    batch = client.post(_base(cid), headers=headers).json()["batch_id"]

    result = client.post(
        f"{_base(cid)}/{batch}/images",
        headers=headers,
        files=[("files", ("ok.png", png(), "image/png")), ("files", ("bad.png", b"junk", "image/png"))],
    ).json()

    assert result["accepted_files"] == ["ok.png"]
    assert result["rejected_files"][0]["name"] == "bad.png"


def test_existing_posters_stop_the_import(client, db, storage) -> None:
    token, cid = _seed(client, db)
    batch = _stage(client, token, cid)
    headers = auth_headers(token)
    assert client.post(f"{_base(cid)}/{batch}/commit", headers=headers).status_code == 201

    assert client.post(_base(cid), headers=headers).status_code == 409
    assert db.scalar(select(func.count()).select_from(Document).where(Document.kind == "poster")) == 2


def test_only_owners_may_import_but_members_may_read(client, db, storage) -> None:
    token, cid = _seed(client, db, "poster-b")
    owner_headers = auth_headers(token)
    batch = _stage(client, token, cid)
    client.post(f"{_base(cid)}/{batch}/commit", headers=owner_headers)
    university_id = university_id_for(client, token)
    add_member(db, university_id=university_id, slug="poster-b", role=Role.VIEWER, local="viewer")
    viewer = auth_headers(login(client, email_for("poster-b", "viewer")))

    assert client.post(_base(cid), headers=viewer).status_code == 403
    assert client.get(f"/conferences/{cid}/posters", headers=viewer).status_code == 200
    assert client.post(_base(cid)).status_code == 401


def test_other_tenant_cannot_use_batch_or_read_posters(client, db, storage) -> None:
    token, cid = _seed(client, db, "poster-c")
    other_token, other_cid = _seed(client, db, "poster-d")
    batch = _stage(client, token, cid)

    cross = client.post(f"{_base(other_cid)}/{batch}/commit", headers=auth_headers(other_token))
    assert cross.status_code == 404
    assert client.get(f"/conferences/{cid}/posters", headers=auth_headers(other_token)).status_code == 404


def test_missing_csv_blocks_commit(client, db, storage) -> None:
    token, cid = _seed(client, db, "poster-e")
    headers = auth_headers(token)
    batch = client.post(_base(cid), headers=headers).json()["batch_id"]

    assert client.post(f"{_base(cid)}/{batch}/commit", headers=headers).status_code == 422


def test_discard_removes_staged_files(client, db, storage) -> None:
    token, cid = _seed(client, db, "poster-f")
    batch = _stage(client, token, cid)

    assert client.delete(f"{_base(cid)}/{batch}", headers=auth_headers(token)).status_code == 204
    assert not (storage / "poster-staging" / batch).exists()
