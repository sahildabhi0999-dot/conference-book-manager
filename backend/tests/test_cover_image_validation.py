"""SEC-002: cover images must be decoded and size-checked, not accepted on magic bytes alone."""

from io import BytesIO

import pytest
from PIL import Image

from app.front_matter_storage import FrontMatterAssetStorage
from app.paper_storage import PaperUploadError


def _png(size, mode="RGB"):
    buffer = BytesIO()
    Image.new(mode, size).save(buffer, "PNG")
    return buffer.getvalue()


def test_valid_cover_is_stored(tmp_path):
    storage = FrontMatterAssetStorage(tmp_path, 5 * 1024 * 1024)
    stored = storage.store_image_bytes(_png((300, 400)), "c.png")
    assert storage.path_for(stored.storage_key).is_file()


def test_header_only_file_is_rejected(tmp_path):
    with pytest.raises(PaperUploadError):
        FrontMatterAssetStorage(tmp_path, 5 * 1024 * 1024).store_image_bytes(b"\x89PNG\r\n\x1a\n" + b"junk", "c.png")
    assert not [p for p in tmp_path.rglob("*") if p.is_file()]  # nothing stored


def test_huge_canvas_is_rejected_even_though_the_file_is_small(tmp_path):
    bomb = _png((20_000, 20_000), "1")  # ~400 megapixels, tiny on disk
    assert len(bomb) < 1024 * 1024
    with pytest.raises(PaperUploadError):
        FrontMatterAssetStorage(tmp_path, 5 * 1024 * 1024).store_image_bytes(bomb, "c.png")
    assert not [p for p in tmp_path.rglob("*") if p.is_file()]
