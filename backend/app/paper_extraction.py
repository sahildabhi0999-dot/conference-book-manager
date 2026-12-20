"""Local-only text and conservative metadata extraction for PDF and DOCX papers."""

import logging
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree

from docx import Document as DocxDocument
from docx.opc.exceptions import PackageNotFoundError
from pypdf import PdfReader
from pypdf.errors import FileNotDecryptedError, PdfReadError, PdfStreamError

logger = logging.getLogger(__name__)
MAX_EXTRACTED_BODY_CHARACTERS = 200_000
_AFFILIATION_PATTERN = re.compile(
    r"\b(universit(?:y|ies)|institute|college|department|faculty|laborator(?:y|ies)|"
    r"school of|research center|@)\b",
    re.IGNORECASE,
)
_SECTION_END_PATTERN = re.compile(
    r"^\s*(?:keywords?|key words|1\.?\s+introduction|introduction)\s*:?\s*$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ExtractionResult:
    status: str
    metadata: dict[str, object] | None
    error: str | None = None


def extract_paper(path: Path) -> ExtractionResult:
    """Extract selectable text locally and return suggestions without asserting accuracy."""
    try:
        if path.suffix.casefold() == ".pdf":
            text = _extract_pdf(path)
        elif path.suffix.casefold() == ".docx":
            text = _extract_docx(path)
        else:
            return ExtractionResult("failed", None, "This paper format is not supported.")
    except (PdfReadError, PdfStreamError, FileNotDecryptedError, PackageNotFoundError,
            zipfile.BadZipFile, ElementTree.ParseError, OSError, ValueError, EOFError,
            KeyError, IndexError) as exc:
        logger.info("Paper text extraction failed (%s)", type(exc).__name__)
        return ExtractionResult(
            "failed",
            None,
            "We could not extract text from this file. It may be damaged or password protected.",
        )

    if not text.strip():
        message = (
            "No selectable text was found. This may be a scanned or image-only PDF; OCR is not performed."
            if path.suffix.casefold() == ".pdf"
            else "No readable text was found in this DOCX document."
        )
        return ExtractionResult(
            "no_text",
            _empty_metadata(),
            message,
        )

    return ExtractionResult("complete", _suggest_metadata(text))


def _extract_pdf(path: Path) -> str:
    reader = PdfReader(path, strict=False)
    if reader.is_encrypted:
        raise FileNotDecryptedError("Encrypted PDFs are not supported.")
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def _extract_docx(path: Path) -> str:
    document = DocxDocument(path)
    text_parts = [paragraph.text for paragraph in document.paragraphs]
    text_parts.extend(
        " | ".join(cell.text for cell in row.cells)
        for table in document.tables
        for row in table.rows
    )
    return "\n".join(text_parts)


def _empty_metadata() -> dict[str, object]:
    return {
        "title": None,
        "authors": [],
        "affiliations": [],
        "abstract": None,
        "keywords": [],
        "body_text": None,
        "body_truncated": False,
    }


def _suggest_metadata(text: str) -> dict[str, object]:
    lines = [line.strip() for line in text.replace("\r", "\n").splitlines() if line.strip()]
    title = next(
        (line for line in lines if not re.fullmatch(r"(?:title|abstract|keywords?)\s*:?", line, re.I)),
        None,
    )

    affiliations = [
        line for line in lines[:20]
        if _AFFILIATION_PATTERN.search(line)
    ][:50]
    abstract_heading = re.compile(
        r"^\s*(?:abstract|summary)\s*(?:[:.\-\u2013\u2014]\s*)?(.*)$",
        re.IGNORECASE,
    )
    abstract_start = next(
        (
            index
            for index, line in enumerate(lines)
            if abstract_heading.match(line)
        ),
        None,
    )
    keywords: list[str] = []
    abstract: str | None = None
    if abstract_start is not None:
        first_fragment = abstract_heading.match(lines[abstract_start])
        abstract_lines: list[str] = (
            [first_fragment.group(1).strip()] if first_fragment and first_fragment.group(1).strip() else []
        )
        for line in lines[abstract_start + 1:]:
            keyword_match = re.match(
                r"(?:keywords?|key\s*words?)\s*[:.\-\u2013\u2014]\s*(.*)", line, re.I
            )
            if keyword_match:
                keywords = _split_entries(keyword_match.group(1))
                break
            if _SECTION_END_PATTERN.match(line):
                break
            abstract_lines.append(line)
        abstract = "\n".join(abstract_lines).strip() or None
    else:
        for line in lines:
            keyword_match = re.match(
                r"(?:keywords?|key\s*words?)\s*[:.\-\u2013\u2014]\s*(.*)", line, re.I
            )
            if keyword_match:
                keywords = _split_entries(keyword_match.group(1))
                break

    author_lines: list[str] = []
    title_index = lines.index(title) if title in lines else -1
    before_abstract = abstract_start if abstract_start is not None else min(len(lines), 12)
    for line in lines[title_index + 1:before_abstract]:
        if _AFFILIATION_PATTERN.search(line) or _SECTION_END_PATTERN.match(line):
            continue
        if len(line) <= 250 and not re.fullmatch(r"\d+", line):
            author_lines.append(line)
        if len(author_lines) == 3:
            break
    authors = _split_entries(" ".join(author_lines))[:50]

    body = "\n".join(lines)
    return {
        "title": title,
        "authors": authors,
        "affiliations": affiliations,
        "abstract": abstract,
        "keywords": keywords[:100],
        "body_text": body[:MAX_EXTRACTED_BODY_CHARACTERS],
        "body_truncated": len(body) > MAX_EXTRACTED_BODY_CHARACTERS,
    }


def _split_entries(value: str) -> list[str]:
    normalized = re.sub(r"\s+(?:and|&)\s+", ",", value, flags=re.IGNORECASE)
    return [entry.strip(" \t,;") for entry in re.split(r"[,;]", normalized) if entry.strip(" \t,;")]
