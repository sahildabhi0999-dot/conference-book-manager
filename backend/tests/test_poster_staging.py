"""Poster staging: real-byte image checks, limits, tenant binding and promote/rollback."""

import io
import struct
import zlib
from pathlib import Path

import pytest

from app import poster_staging
from app.poster_staging import PosterStaging, StagingError


def png(width: int = 200, height: int = 150) -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (30, 90, 160)).save(buffer, "PNG")
    return buffer.getvalue()


def jpeg(width: int = 300, height: int = 200) -> bytes:
    # A real, fully decodable JPEG: staging now decodes the whole image, not only its header.
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (160, 60, 30)).save(buffer, "JPEG", quality=85)
    return buffer.getvalue()


def header_only_jpeg(width: int = 300, height: int = 200) -> bytes:
    """Valid JPEG header (SOF with dimensions) but no image data at all."""
    sof = struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + b"\xff\xe0" + struct.pack(">H", 4) + b"\x00\x00" + b"\xff\xc0" + struct.pack(">H", len(sof) + 2) + sof + b"\xff\xd9"


@pytest.mark.parametrize(
    "name, data",
    [
        ("truncated.png", png(400, 300)[:80]),
        ("truncated.jpg", jpeg(400, 300)[:300]),
        ("header-only.jpg", header_only_jpeg(400, 300)),
    ],
)
def test_damaged_images_are_refused_and_leave_nothing_behind(staging: PosterStaging, name: str, data: bytes) -> None:
    batch = staging.create_batch("uni", "conf")
    with pytest.raises(StagingError):
        staging.add_image(batch, "uni", "conf", name, io.BytesIO(data))
    assert staging.manifest(batch, "uni", "conf")["images"] == {}
    assert sorted(p.name for p in (staging.staging_root / batch).iterdir()) == ["manifest.json"]


@pytest.fixture()
def staging(tmp_path: Path) -> PosterStaging:
    return PosterStaging(tmp_path / "store")


def _batch(staging: PosterStaging) -> str:
    return staging.create_batch("uni", "conf")


def test_png_and_jpeg_are_accepted_with_dimensions(staging: PosterStaging) -> None:
    batch = _batch(staging)
    one = staging.add_image(batch, "uni", "conf", "a.png", io.BytesIO(png(640, 480)))
    two = staging.add_image(batch, "uni", "conf", "b.jpg", io.BytesIO(jpeg(300, 200)))

    assert (one.width, one.height, one.ext) == (640, 480, "png")
    assert (two.width, two.height, two.ext) == (300, 200, "jpg")
    assert staging.image_names(staging.manifest(batch, "uni", "conf")) == ["a.png", "b.jpg"]


@pytest.mark.parametrize(
    "name,data,fragment",
    [
        ("a.png", b"not an image", "not a readable"),
        ("a.png", jpeg(), "does not match"),
        ("a.jpg", png(), "does not match"),
        ("a.png", png(50, 50), "each side must be"),
        ("a.png", png(20000, 200), "each side must be"),
        ("a.png", b"", "empty"),
        ("../a.png", png(), "bare file name"),
        ("a.gif", png(), "must end with"),
    ],
    ids=["junk", "jpeg-as-png", "png-as-jpg", "too-small", "too-large", "empty", "path-traversal", "wrong-extension"],
)
def test_bad_images_are_rejected_and_leave_nothing(staging: PosterStaging, name, data, fragment) -> None:
    batch = _batch(staging)

    with pytest.raises(StagingError, match=fragment):
        staging.add_image(batch, "uni", "conf", name, io.BytesIO(data))

    directory = staging.staging_root / batch
    assert sorted(path.name for path in directory.iterdir()) == ["manifest.json"]


def test_duplicate_name_size_count_and_total_limits(staging: PosterStaging, monkeypatch) -> None:
    batch = _batch(staging)
    staging.add_image(batch, "uni", "conf", "a.png", io.BytesIO(png()))
    with pytest.raises(StagingError, match="already uploaded"):
        staging.add_image(batch, "uni", "conf", "a.png", io.BytesIO(png()))

    monkeypatch.setattr(poster_staging, "MAX_IMAGE_BYTES", 10)
    with pytest.raises(StagingError, match="larger than"):
        staging.add_image(batch, "uni", "conf", "big.png", io.BytesIO(png()))
    monkeypatch.undo()

    monkeypatch.setattr(poster_staging, "MAX_IMAGE_COUNT", 1)
    with pytest.raises(StagingError, match="at most"):
        staging.add_image(batch, "uni", "conf", "b.png", io.BytesIO(png()))
    monkeypatch.undo()

    monkeypatch.setattr(poster_staging, "MAX_TOTAL_BYTES", len(png()) + 5)
    with pytest.raises(StagingError, match="Total upload"):
        staging.add_image(batch, "uni", "conf", "c.png", io.BytesIO(png()))


def test_batch_is_bound_to_tenant_and_conference(staging: PosterStaging) -> None:
    batch = _batch(staging)

    for university, conference in (("other", "conf"), ("uni", "other")):
        with pytest.raises(StagingError, match="Unknown import batch"):
            staging.manifest(batch, university, conference)
    with pytest.raises(StagingError, match="Unknown import batch"):
        staging.manifest("../../etc", "uni", "conf")


def test_promote_moves_files_and_rollback_restores_them(staging: PosterStaging) -> None:
    batch = _batch(staging)
    staging.add_image(batch, "uni", "conf", "a.png", io.BytesIO(png()))
    staging.add_image(batch, "uni", "conf", "b.jpg", io.BytesIO(jpeg()))
    manifest = staging.manifest(batch, "uni", "conf")

    keys = staging.promote(batch, manifest, ["a.png", "b.jpg"])
    assert all(staging.final_path(key).exists() for key in keys.values())

    staging.undo_promote()
    assert not any(staging.final_path(key).exists() for key in keys.values())
    assert len([p for p in (staging.staging_root / batch).iterdir() if p.suffix in (".png", ".jpg")]) == 2


def test_final_path_rejects_traversal(staging: PosterStaging) -> None:
    for bad in ("../x.png", "posters/../x.png", "posters/abc.png", "/etc/passwd"):
        with pytest.raises(StagingError):
            staging.final_path(bad)


def test_stale_batches_are_purged(staging: PosterStaging) -> None:
    import os, time

    batch = _batch(staging)
    old = time.time() - 3 * 24 * 3600
    os.utime(staging.staging_root / batch, (old, old))
    staging.purge_stale()
    assert not (staging.staging_root / batch).exists()
