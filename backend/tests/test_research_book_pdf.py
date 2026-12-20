"""The Research Paper Book PDF renderer, tested on its own (reportlab, pypdf and Pillow only)."""

from io import BytesIO
from pathlib import Path

from pypdf import PdfReader
from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfgen import canvas

from app.poster_book_pdf import BookData
from app.research_book_pdf import PaperRow, ResearchOptions, render_research_book

FRONT = {
    "cover": {"title": "Proceedings Title", "year": "2026", "org": "Org"},
    "title": {"pre": "", "title": "Title Page", "year": "2026", "by": "", "org": ""},
    "org": {"text": ""},
    "tpc": {"text": ""},
    "preface": {"text": "A short preface. " * 20},
    "toc": {"heading": "Contents", "ovr": {"2": "Overridden title"}},
}
BODY = "\n".join(f"Paragraph {i}. " + "Findings were measured across many samples. " * 14 for i in range(1, 26))


def _pdf(path: Path, sizes: list, label: str) -> Path:
    c = canvas.Canvas(str(path))
    for number, size in enumerate(sizes, 1):
        c.setPageSize(size)
        c.setFont("Helvetica-Bold", 24)
        c.drawString(60, size[1] - 100, f"{label} original page {number}")
        c.showPage()
    c.save()
    return path


def _data(front=FRONT) -> BookData:
    return BookData("Conf", 2026, "Org", {"publisher": "Press"}, front, {"footer_text": "Footer"})


def _papers(tmp_path: Path) -> list[PaperRow]:
    broken = tmp_path / "broken.pdf"
    broken.write_bytes(b"%PDF-1.4 not really a pdf")
    return [
        PaperRow("Alpha from PDF", ["A. One"], [], "", False, _pdf(tmp_path / "a.pdf", [letter, letter, landscape(letter)], "Alpha")),
        PaperRow("Gamma from Word", ["B. Two"], ["Dept"], BODY, True, None),
        PaperRow("Broken upload", ["C. Three"], [], "Fallback text here.", False, broken),
    ]


def test_pages_are_all_a4_and_the_count_matches(tmp_path: Path) -> None:
    pdf, count, _ = render_research_book(_data(), _papers(tmp_path))
    reader = PdfReader(BytesIO(pdf))
    assert len(reader.pages) == count and count % 2 == 0
    assert all(round(float(p.mediabox.width)) == 595 and round(float(p.mediabox.height)) == 842 for p in reader.pages)


def test_original_pdf_pages_are_kept_and_word_papers_are_typeset(tmp_path: Path) -> None:
    pdf, _, _ = render_research_book(_data(), _papers(tmp_path))
    text = [p.extract_text() for p in PdfReader(BytesIO(pdf)).pages]
    assert sum("Alpha original page" in t for t in text) == 3
    assert any("Gamma from Word" in t for t in text) and any("truncated" in t for t in text)
    assert sum("Paragraph" in t and "Findings were measured" in t for t in text) > 3  # long text flows over several pages


def test_contents_lists_each_papers_real_first_page(tmp_path: Path) -> None:
    pdf, _, _ = render_research_book(_data(), _papers(tmp_path))
    toc = next(p.extract_text() for p in PdfReader(BytesIO(pdf)).pages if "Alpha from PDF" in p.extract_text() and "Contents" in p.extract_text())
    lines = [" ".join(line.split()) for line in toc.splitlines()]
    assert "Alpha from PDF" in lines and lines[lines.index("Alpha from PDF") + 1] == "1"
    gamma = lines.index("Overridden title") + 1  # the override replaces the title but keeps the real number
    assert lines[gamma].isdigit() and int(lines[gamma]) > 3


def test_an_unreadable_pdf_falls_back_to_its_text_and_is_reported(tmp_path: Path) -> None:
    pdf, _, warnings = render_research_book(_data(), _papers(tmp_path))
    assert len(warnings) == 1 and "Broken upload" in warnings[0]
    assert any("Fallback text here" in p.extract_text() for p in PdfReader(BytesIO(pdf)).pages)


def test_options(tmp_path: Path) -> None:
    papers = _papers(tmp_path)
    plain, plain_count, _ = render_research_book(_data(), papers, ResearchOptions(include_front_matter=False, include_covers=False))
    full, full_count, _ = render_research_book(_data(), papers)
    assert plain_count < full_count
    stamped, _, _ = render_research_book(_data(), papers, ResearchOptions(stamp_page_numbers=True))
    first = next(i for i, p in enumerate(PdfReader(BytesIO(full)).pages) if "Alpha original page 1" in p.extract_text())
    assert PdfReader(BytesIO(stamped)).pages[first].extract_text().split()[-1] == "1"


def test_bookmarks(tmp_path: Path) -> None:
    pdf, _, _ = render_research_book(_data(), _papers(tmp_path))
    top = [item.title for item in PdfReader(BytesIO(pdf)).outline if not isinstance(item, list)]
    assert top[0] == "Front cover" and "Papers" in top and top[-1] == "Back cover"


def test_without_front_matter_data(tmp_path: Path) -> None:
    pdf, count, _ = render_research_book(_data(front=None), _papers(tmp_path))
    assert len(PdfReader(BytesIO(pdf)).pages) == count
