"""Safe temporary staging for poster import batches (filesystem only, no database, no web framework).

Layout under ``<storage root>/poster-staging/<batch_id>/``: staged image files named ``<n>.<ext>``,
an optional ``poster.csv`` and ``manifest.json`` (owner, original-name -> staged-name map).
Final poster images live in ``<storage root>/posters/<uuid>.<ext>``.
Nothing here touches the database; a batch that is never committed is simply discarded.
"""

import hashlib
import json
import os
import re
import shutil
import struct
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from PIL import Image

from app.poster_import import MAX_CSV_BYTES, bad_filename

MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 200 * 1024 * 1024
MAX_IMAGE_COUNT = 500
MIN_DIMENSION = 100
MAX_DIMENSION = 12000
MAX_PIXELS = 100_000_000
STALE_SECONDS = 24 * 3600
_BATCH_ID = re.compile(r"^[0-9a-f]{32}$")
_FINAL_KEY = re.compile(r"^posters/[0-9a-f]{32}\.(?:png|jpg)$")


class StagingError(ValueError):
    """A user-correctable staging problem."""


def inspect_image(path: Path) -> tuple[str, int, int]:
    """Return (extension, width, height) from the file's real bytes: PNG or JPEG only."""
    with path.open("rb") as source:
        head = source.read(24)
        if head.startswith(b"\x89PNG\r\n\x1a\n") and head[12:16] == b"IHDR":
            width, height = struct.unpack(">II", head[16:24])
            return "png", width, height
        if head.startswith(b"\xff\xd8"):
            source.seek(2)
            while True:
                marker = source.read(2)
                if len(marker) < 2 or marker[0] != 0xFF:
                    break
                code = marker[1]
                if code == 0xFF:
                    source.seek(-1, 1)
                    continue
                if code in (0xD8, 0x01) or 0xD0 <= code <= 0xD7:
                    continue
                length_bytes = source.read(2)
                if len(length_bytes) < 2:
                    break
                (length,) = struct.unpack(">H", length_bytes)
                if code in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    data = source.read(5)
                    if len(data) < 5:
                        break
                    height, width = struct.unpack(">HH", data[1:5])
                    return "jpg", width, height
                source.seek(length - 2, 1)
    raise StagingError("not a readable PNG or JPEG image")


def image_decodes(path: Path, ext: str, width: int, height: int) -> bool:
    """Decode the whole image once, so a file with a valid header but damaged data is refused.

    Only the header was checked before, and a damaged poster then printed as a blank
    "Poster image unavailable" page. JPEGs are decoded at reduced scale (the whole stream is
    still read, so truncation is caught) to keep memory and time low.
    """
    try:
        with Image.open(path) as image:
            if ext == "jpg":
                image.draft("RGB", (max(1, width // 8), max(1, height // 8)))
            image.load()
        return True
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return False


def _write_json_atomic(path: Path, data: dict) -> None:
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data), encoding="utf-8")
    os.replace(temporary, path)


@dataclass(frozen=True)
class StagedImage:
    name: str
    staged: str
    size: int
    width: int
    height: int
    sha256: str
    ext: str


class PosterStaging:
    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).expanduser().resolve()
        self.staging_root = self.root / "poster-staging"
        self.final_root = self.root / "posters"

    # ---- batches -------------------------------------------------------------------------
    def _dir(self, batch_id: str) -> Path:
        if not _BATCH_ID.fullmatch(batch_id):
            raise StagingError("Unknown import batch.")
        return self.staging_root / batch_id

    def create_batch(self, university_id: str, conference_id: str) -> str:
        self.staging_root.mkdir(parents=True, exist_ok=True)
        self.purge_stale()
        batch_id = uuid.uuid4().hex
        directory = self.staging_root / batch_id
        directory.mkdir()
        _write_json_atomic(
            directory / "manifest.json",
            {"university_id": university_id, "conference_id": conference_id, "images": {}, "csv": False},
        )
        return batch_id

    def manifest(self, batch_id: str, university_id: str, conference_id: str) -> dict:
        directory = self._dir(batch_id)
        try:
            data = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise StagingError("Unknown import batch.") from None
        if data.get("university_id") != university_id or data.get("conference_id") != conference_id:
            raise StagingError("Unknown import batch.")  # same message: no tenant discovery
        return data

    def discard(self, batch_id: str) -> None:
        shutil.rmtree(self._dir(batch_id), ignore_errors=True)

    def purge_stale(self) -> None:
        if not self.staging_root.exists():
            return
        cutoff = time.time() - STALE_SECONDS
        for entry in self.staging_root.iterdir():
            try:
                if entry.is_dir() and entry.stat().st_mtime < cutoff:
                    shutil.rmtree(entry, ignore_errors=True)
            except OSError:
                continue

    # ---- images --------------------------------------------------------------------------
    def add_image(
        self, batch_id: str, university_id: str, conference_id: str, filename: str | None, source: BinaryIO
    ) -> StagedImage:
        """Stage one image or raise StagingError. A rejected file leaves nothing behind."""
        manifest = self.manifest(batch_id, university_id, conference_id)
        name = filename or ""
        reason = bad_filename(name)
        if reason:
            raise StagingError(reason)
        images: dict = manifest["images"]
        if name in images:
            raise StagingError(f"'{name}' was already uploaded in this batch")
        if len(images) >= MAX_IMAGE_COUNT:
            raise StagingError(f"A batch can hold at most {MAX_IMAGE_COUNT} images")
        used = sum(item["size"] for item in images.values())

        directory = self._dir(batch_id)
        temporary = directory / f".{uuid.uuid4().hex}.part"
        hasher = hashlib.sha256()
        size = 0
        try:
            with temporary.open("xb") as target:
                while chunk := source.read(64 * 1024):
                    size += len(chunk)
                    if size > MAX_IMAGE_BYTES:
                        raise StagingError(f"'{name}' is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MiB")
                    if used + size > MAX_TOTAL_BYTES:
                        raise StagingError(f"Total upload exceeds {MAX_TOTAL_BYTES // (1024 * 1024)} MiB")
                    hasher.update(chunk)
                    target.write(chunk)
            if size == 0:
                raise StagingError(f"'{name}' is empty")
            try:
                ext, width, height = inspect_image(temporary)
            except (StagingError, OSError, struct.error):
                raise StagingError(f"'{name}' is not a readable PNG or JPEG image") from None
            declared = name.rsplit(".", 1)[-1].lower()
            if (ext == "png") != (declared == "png"):
                raise StagingError(f"'{name}' has an extension that does not match its content ({ext.upper()})")
            if not (MIN_DIMENSION <= width <= MAX_DIMENSION and MIN_DIMENSION <= height <= MAX_DIMENSION):
                raise StagingError(
                    f"'{name}' is {width}x{height}px; each side must be {MIN_DIMENSION}-{MAX_DIMENSION}px"
                )
            if width * height > MAX_PIXELS:
                raise StagingError(f"'{name}' has too many pixels")
            if not image_decodes(temporary, ext, width, height):
                raise StagingError(f"'{name}' is damaged or incomplete and cannot be printed; export it again")
            staged = f"{len(images)}-{uuid.uuid4().hex[:8]}.{ext}"
            os.replace(temporary, directory / staged)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
        images[name] = {
            "staged": staged, "size": size, "width": width, "height": height,
            "sha256": hasher.hexdigest(), "ext": ext,
        }
        _write_json_atomic(directory / "manifest.json", manifest)
        return StagedImage(name, staged, size, width, height, hasher.hexdigest(), ext)

    def image_names(self, manifest: dict) -> list[str]:
        return sorted(manifest["images"])

    # ---- csv -----------------------------------------------------------------------------
    def set_csv(self, batch_id: str, university_id: str, conference_id: str, data: bytes) -> None:
        manifest = self.manifest(batch_id, university_id, conference_id)
        if len(data) > MAX_CSV_BYTES:
            raise StagingError("CSV file is too large")
        directory = self._dir(batch_id)
        temporary = directory / "poster.csv.part"
        temporary.write_bytes(data)
        os.replace(temporary, directory / "poster.csv")
        manifest["csv"] = True
        _write_json_atomic(directory / "manifest.json", manifest)

    def read_csv(self, batch_id: str, manifest: dict) -> bytes | None:
        if not manifest.get("csv"):
            return None
        return (self._dir(batch_id) / "poster.csv").read_bytes()

    # ---- commit support ------------------------------------------------------------------
    def promote(self, batch_id: str, manifest: dict, names: list[str]) -> dict[str, str]:
        """Move the named staged images to final storage. Returns {name: storage_key}.

        On any failure every file already moved is removed again and the staged copy restored."""
        directory = self._dir(batch_id)
        self.final_root.mkdir(parents=True, exist_ok=True)
        moved: list[tuple[Path, Path]] = []
        keys: dict[str, str] = {}
        try:
            for name in names:
                item = manifest["images"][name]
                key = f"posters/{uuid.uuid4().hex}.{item['ext']}"
                destination = self.final_path(key)
                source = directory / item["staged"]
                os.replace(source, destination)
                moved.append((source, destination))
                keys[name] = key
        except BaseException:
            self.rollback(moved)
            raise
        self._moved = moved
        return keys

    @staticmethod
    def rollback(moved: list[tuple[Path, Path]]) -> None:
        for source, destination in moved:
            try:
                if destination.exists():
                    os.replace(destination, source)
            except OSError:
                destination.unlink(missing_ok=True)

    def undo_promote(self) -> None:
        self.rollback(getattr(self, "_moved", []))
        self._moved = []

    def final_path(self, storage_key: str) -> Path:
        if not _FINAL_KEY.fullmatch(storage_key):
            raise StagingError("The stored file reference is invalid.")
        candidate = (self.root / storage_key).resolve()
        if candidate.parent != self.final_root.resolve():
            raise StagingError("The stored file reference is invalid.")
        return candidate
