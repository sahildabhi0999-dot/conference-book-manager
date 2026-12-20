"""Safe local storage for uploaded research-paper source files."""

import hashlib
import os
import re
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO
from xml.etree import ElementTree

PDF_CONTENT_TYPE = "application/pdf"
DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MAX_DOCX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_DOCX_COMPRESSION_RATIO = 1000
_STORAGE_KEY_PATTERN = re.compile(r"^[0-9a-f]{32}\.(?:pdf|docx)$")


class PaperUploadError(ValueError):
    """A user-correctable upload validation failure."""


class PaperStorageError(RuntimeError):
    """A stored file could not be addressed safely."""


@dataclass(frozen=True)
class StoredPaperFile:
    storage_key: str
    original_filename: str
    content_type: str
    file_size: int
    sha256: str


def safe_display_filename(filename: str | None) -> str:
    """Reduce the client filename to printable display text, never a storage path."""
    value = (filename or "").replace("\\", "/").split("/")[-1]
    value = "".join(character for character in value if character.isprintable()).strip()
    return value[:512]


class PaperStorage:
    def __init__(self, root: str | Path, max_upload_bytes: int) -> None:
        self.root = Path(root).expanduser().resolve()
        self.max_upload_bytes = max_upload_bytes

    def store(self, source: BinaryIO, filename: str | None) -> StoredPaperFile:
        safe_name = safe_display_filename(filename)
        suffix = Path(safe_name).suffix.casefold()
        if suffix not in {".pdf", ".docx"}:
            raise PaperUploadError("Choose a PDF or DOCX file.")
        if not safe_name:
            raise PaperUploadError("The uploaded file must have a filename.")

        self.root.mkdir(parents=True, exist_ok=True)
        storage_key = f"{uuid.uuid4().hex}{suffix}"
        destination = self.root / storage_key
        hasher = hashlib.sha256()
        file_size = 0
        try:
            with destination.open("xb") as target:
                while chunk := source.read(64 * 1024):
                    file_size += len(chunk)
                    if file_size > self.max_upload_bytes:
                        size_limit = (
                            f"{self.max_upload_bytes / (1024 * 1024):g} MiB"
                            if self.max_upload_bytes >= 1024 * 1024
                            else f"{self.max_upload_bytes} bytes"
                        )
                        raise PaperUploadError(
                            f"Files must be {size_limit} or smaller."
                        )
                    hasher.update(chunk)
                    target.write(chunk)
                target.flush()
                os.fsync(target.fileno())

            if file_size == 0:
                raise PaperUploadError("The selected file is empty.")

            content_type = self._validate_file(destination, suffix)
            return StoredPaperFile(
                storage_key=storage_key,
                original_filename=safe_name,
                content_type=content_type,
                file_size=file_size,
                sha256=hasher.hexdigest(),
            )
        except BaseException:
            destination.unlink(missing_ok=True)
            raise

    def path_for(self, storage_key: str) -> Path:
        if not _STORAGE_KEY_PATTERN.fullmatch(storage_key):
            raise PaperStorageError("The stored file reference is invalid.")
        candidate = (self.root / storage_key).resolve()
        if candidate.parent != self.root:
            raise PaperStorageError("The stored file reference is invalid.")
        return candidate

    def delete(self, storage_key: str) -> None:
        self.path_for(storage_key).unlink(missing_ok=True)

    def stage_delete(self, storage_key: str) -> tuple[Path, Path] | None:
        source = self.path_for(storage_key)
        if not source.exists():
            return None
        staged = self.root / f".{uuid.uuid4().hex}.deleting"
        source.replace(staged)
        return source, staged

    @staticmethod
    def restore_delete(staged_delete: tuple[Path, Path] | None) -> None:
        if staged_delete is not None and staged_delete[1].exists():
            staged_delete[1].replace(staged_delete[0])

    @staticmethod
    def finalize_delete(staged_delete: tuple[Path, Path] | None) -> None:
        if staged_delete is not None:
            staged_delete[1].unlink(missing_ok=True)

    @staticmethod
    def _validate_file(path: Path, suffix: str) -> str:
        if suffix == ".pdf":
            with path.open("rb") as source:
                if not source.read(5).startswith(b"%PDF-"):
                    raise PaperUploadError("This file is not a readable PDF document.")
            return PDF_CONTENT_TYPE

        try:
            with zipfile.ZipFile(path) as archive:
                entries = archive.infolist()
                if sum(entry.file_size for entry in entries) > MAX_DOCX_UNCOMPRESSED_BYTES:
                    raise PaperUploadError("This DOCX file expands beyond the supported size.")
                for entry in entries:
                    if entry.compress_size == 0 and entry.file_size > 0:
                        raise PaperUploadError("This DOCX file has an invalid archive structure.")
                    if (
                        entry.compress_size > 0
                        and entry.file_size / entry.compress_size > MAX_DOCX_COMPRESSION_RATIO
                    ):
                        raise PaperUploadError("This DOCX file has an invalid archive structure.")
                if "word/document.xml" not in archive.namelist():
                    raise PaperUploadError("This file is not a valid DOCX document.")
                if archive.testzip() is not None:
                    raise PaperUploadError("This DOCX file is damaged and cannot be opened.")
                with archive.open("word/document.xml") as document_xml:
                    ElementTree.parse(document_xml)
        except (OSError, zipfile.BadZipFile, ElementTree.ParseError, RuntimeError) as exc:
            raise PaperUploadError("This DOCX file is damaged and cannot be opened.") from exc
        return DOCX_CONTENT_TYPE
