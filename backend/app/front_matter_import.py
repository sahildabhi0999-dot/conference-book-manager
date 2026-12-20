"""DOCX extraction for front-matter imports; preserves paragraph/table order and embedded images."""

import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn


@dataclass(frozen=True)
class ImportedImage:
    filename: str
    data: bytes


@dataclass(frozen=True)
class FrontMatterExtraction:
    paragraphs: list[str]
    tables: list[list[list[str]]]
    images: list[ImportedImage]
    warnings: list[str]
    blocks: list[dict]


def extract_front_matter_docx(path: Path) -> FrontMatterExtraction:
    document = Document(path)
    paragraphs = [p.text.strip() for p in document.paragraphs if p.text.strip()]
    tables = [[[cell.text.strip() for cell in row.cells] for row in table.rows] for table in document.tables]
    blocks: list[dict] = []
    # python-docx exposes paragraphs and tables separately. Iterate the body XML so
    # their document order survives import. Run formatting is retained where Word
    # exposes it; unsupported layout properties are intentionally left editable.
    paragraph_by_element = {id(p._p): p for p in document.paragraphs}
    table_by_element = {id(t._tbl): t for t in document.tables}
    for child in document.element.body.iterchildren():
        if child.tag == qn("w:p"):
            paragraph = paragraph_by_element.get(id(child))
            if paragraph is None:
                continue
            runs = [{"text": run.text, "bold": bool(run.bold), "italic": bool(run.italic), "underline": bool(run.underline)} for run in paragraph.runs if run.text]
            text = "".join(run["text"] for run in runs).strip()
            if text:
                blocks.append({"type": "paragraph", "text": text, "style": paragraph.style.name or "Normal", "runs": runs})
            # Inline drawings belong immediately after the paragraph that contains
            # their anchor. Their binary is collected below from word/media.
            for blip in paragraph._p.xpath(".//a:blip"):
                relationship_id = blip.get(qn("r:embed"))
                related = document.part.related_parts.get(relationship_id) if relationship_id else None
                if related is not None:
                    blocks.append({"type": "image", "filename": Path(str(related.partname)).name})
        elif child.tag == qn("w:tbl"):
            table = table_by_element.get(id(child))
            if table is not None:
                blocks.append({"type": "table", "rows": [[cell.text for cell in row.cells] for row in table.rows]})
    images: list[ImportedImage] = []
    warnings: list[str] = []
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if not name.startswith("word/media/"):
                continue
            data = archive.read(name)
            if data:
                images.append(ImportedImage(Path(name).name, data))
    if not paragraphs and not any(any(row) for table in tables):
        warnings.append("No readable paragraphs or table cells were found in this document.")
    if any(paragraph.style.name not in {"Normal", ""} for paragraph in document.paragraphs):
        warnings.append("Heading and paragraph order were preserved; unsupported Word styling may need manual review.")
    return FrontMatterExtraction(paragraphs, tables, images, warnings, blocks)


def map_section(section: str, extraction: FrontMatterExtraction) -> tuple[dict[str, str], dict[str, str]]:
    lines = extraction.paragraphs
    all_text = "\n".join(lines)
    if section == "cover":
        return {}, {"title": lines[0] if lines else "", "year": _first_year(lines), "org": lines[-1] if len(lines) > 1 else ""}
    if section == "title":
        return {}, {
            "pre": lines[0] if lines else "",
            "title": lines[1] if len(lines) > 1 else "",
            "year": _first_year(lines),
            "by": next((line for line in lines if re.search(r"\b(edit|compiled|prepared)\b", line, re.I)), ""),
            "org": "\n".join(lines[2:]) if len(lines) > 2 else "",
        }
    if section == "committee":
        committee_lines = list(lines)
        for table in extraction.tables:
            for row in table:
                committee_lines.append(" | ".join(value for value in row if value))
        return {}, {"org": _committee_text(committee_lines), "tpc": ""}
    if section == "preface":
        return {}, {"text": "\n\n".join(lines) if lines else all_text}
    raise ValueError("Unsupported front-matter section.")


def _first_year(lines: list[str]) -> str:
    for line in lines:
        match = re.search(r"\b(19|20)\d{2}\b", line)
        if match: return match.group(0)
    return ""


def _committee_text(lines: list[str]) -> str:
    rendered: list[str] = []
    for line in lines:
        clean = line.strip()
        if not clean: continue
        if re.search(r"committee|chair|patron|secretary|treasurer|editor", clean, re.I) and len(clean) < 100:
            rendered.append("# " + clean.lstrip("# "))
        else:
            rendered.append(clean)
    return "\n".join(rendered)
