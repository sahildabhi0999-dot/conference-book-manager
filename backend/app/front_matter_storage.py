"""Safe storage for front-matter assets extracted from, or attached to, DOCX imports."""

import hashlib
from io import BytesIO
import os
import re
import uuid
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from PIL import Image, ImageOps, UnidentifiedImageError

from app.paper_storage import PaperUploadError, safe_display_filename

_IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
MAX_IMAGE_DIMENSION = 12_000  # per side; same limits as poster images (poster_staging.py)
MAX_IMAGE_PIXELS = 100_000_000
_KEY = re.compile(r"^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$")


@dataclass(frozen=True)
class StoredFrontMatterAsset:
    storage_key: str
    original_filename: str
    content_type: str
    file_size: int
    sha256: str


class FrontMatterAssetStorage:
    def __init__(self, root: str | Path, max_bytes: int) -> None:
        self.root = (Path(root) / "front-matter-assets").resolve()
        self.max_bytes = max_bytes

    def store_image(self, source: BinaryIO, filename: str | None, content_type: str | None = None) -> StoredFrontMatterAsset:
        name = safe_display_filename(filename)
        raw = source.read(self.max_bytes + 1)
        return self.store_image_bytes(raw, name, content_type)

    def store_image_bytes(self, raw: bytes, filename: str, content_type: str | None = None) -> StoredFrontMatterAsset:
        if not raw:
            raise PaperUploadError("The image file is empty.")
        if len(raw) > self.max_bytes:
            raise PaperUploadError(f"Images must be {self.max_bytes // (1024 * 1024)} MiB or smaller.")
        detected = self._detect(raw)
        if content_type and content_type not in _IMAGE_TYPES:
            raise PaperUploadError("Choose a PNG, JPEG, GIF, or WebP image.")
        if detected is None:
            raise PaperUploadError("Choose a readable PNG, JPEG, GIF, or WebP image.")
        self._check_decodable(raw)
        self.root.mkdir(parents=True, exist_ok=True)
        key = f"{uuid.uuid4().hex}{_IMAGE_TYPES[detected]}"
        path = self.root / key
        with path.open("xb") as target:
            target.write(raw)
            target.flush()
            os.fsync(target.fileno())
        return StoredFrontMatterAsset(key, filename or key, detected, len(raw), hashlib.sha256(raw).hexdigest())

    def store_logo(
        self, source: BinaryIO, filename: str | None, content_type: str | None
    ) -> StoredFrontMatterAsset:
        raw = source.read(self.max_bytes + 1)
        if not raw:
            raise PaperUploadError("The logo image is empty.")
        if len(raw) > self.max_bytes:
            raise PaperUploadError(
                f"Logo images must be {self.max_bytes // (1024 * 1024)} MiB or smaller."
            )

        detected = self._detect(raw)
        if detected not in {"image/png", "image/jpeg"} or content_type != detected:
            raise PaperUploadError("Choose a PNG or JPEG logo image.")

        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(raw)) as image:
                    if image.format not in {"PNG", "JPEG"}:
                        raise PaperUploadError("Choose a PNG or JPEG logo image.")
                    if image.width * image.height > 40_000_000:
                        raise PaperUploadError("The logo image dimensions are too large.")
                    image.verify()
                with Image.open(BytesIO(raw)) as image:
                    image.load()
                    normalized = ImageOps.exif_transpose(image)
                    if detected == "image/jpeg":
                        if normalized.mode not in {"RGB", "L"}:
                            background = Image.new("RGB", normalized.size, "white")
                            if "A" in normalized.getbands():
                                background.paste(normalized, mask=normalized.getchannel("A"))
                            else:
                                background.paste(normalized.convert("RGB"))
                            normalized = background
                        else:
                            normalized = normalized.convert("RGB")
                    elif normalized.mode not in {"RGB", "RGBA"}:
                        normalized = normalized.convert("RGBA")

                    output = BytesIO()
                    image_format = "PNG" if detected == "image/png" else "JPEG"
                    normalized.save(
                        output,
                        format=image_format,
                        optimize=True,
                        **({"quality": 90} if image_format == "JPEG" else {}),
                    )
                    raw = output.getvalue()
        except PaperUploadError:
            raise
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning, UnidentifiedImageError) as exc:
            raise PaperUploadError("The logo image is corrupted or cannot be decoded.") from exc

        if len(raw) > self.max_bytes:
            raise PaperUploadError(
                f"Logo images must be {self.max_bytes // (1024 * 1024)} MiB or smaller."
            )

        self.root.mkdir(parents=True, exist_ok=True)
        extension = ".png" if detected == "image/png" else ".jpg"
        key = f"{uuid.uuid4().hex}{extension}"
        path = self.root / key
        with path.open("xb") as target:
            target.write(raw)
            target.flush()
            os.fsync(target.fileno())

        display_name = safe_display_filename(filename)
        if not display_name:
            display_name = "logo"
        display_name = f"{Path(display_name).stem or 'logo'}{extension}"
        return StoredFrontMatterAsset(
            key, display_name, detected, len(raw), hashlib.sha256(raw).hexdigest()
        )

    def path_for(self, key: str) -> Path:
        if not _KEY.fullmatch(key):
            raise ValueError("Invalid front-matter asset reference.")
        path = (self.root / key).resolve()
        if path.parent != self.root:
            raise ValueError("Invalid front-matter asset reference.")
        return path

    def delete(self, key: str) -> None:
        self.path_for(key).unlink(missing_ok=True)

    @staticmethod
    def _check_decodable(raw: bytes) -> None:
        """Reject images that only look valid: unreadable data or a canvas big enough to exhaust memory
        when the book is rendered. Header-only checks (magic bytes) are not enough."""
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(raw)) as image:
                    if max(image.size) > MAX_IMAGE_DIMENSION or image.width * image.height > MAX_IMAGE_PIXELS:
                        raise PaperUploadError("The image dimensions are too large.")
                    image.verify()
        except PaperUploadError:
            raise
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning, UnidentifiedImageError) as exc:
            raise PaperUploadError("Choose a readable PNG, JPEG, GIF, or WebP image.") from exc

    @staticmethod
    def _detect(raw: bytes) -> str | None:
        if raw.startswith(b"\x89PNG\r\n\x1a\n"): return "image/png"
        if raw.startswith(b"\xff\xd8\xff"): return "image/jpeg"
        if raw.startswith((b"GIF87a", b"GIF89a")): return "image/gif"
        if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP": return "image/webp"
        return None
