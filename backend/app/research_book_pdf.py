"""Renders a Research Paper Book as a print-ready A4 PDF.

Order: cover, front matter (title page, committee, preface, contents), every paper in book order,
a blank page if needed, then the back cover.

* A paper uploaded as PDF keeps its original pages: each is scaled to fit A4 (vector content stays vector).
* A paper uploaded as Word is typeset from its extracted text with the saved formatting template.
* The contents page lists the real starting page of each paper (page 1 is the first page of the first paper).

Plain Python (reportlab, pypdf, Pillow): no database or web framework, so it is testable on its own.
"""

from __future__ import annotations

import io
from dataclasses import dataclass, field
from pathlib import Path

from pypdf import PageObject, PdfReader, PdfWriter, Transformation
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph
from xml.sax.saxutils import escape

from app.poster_book_pdf import (
    CONTENTS_PER_PAGE,
    INK,
    MUTED,
    PAGE_H,
    PAGE_W,
    PREFACE_CHARS,
    BookData,
    Options,
    Page,
    _Renderer,
    _style,
    chunk_text,
    committee_sections,
    mm,
    to_roman,
)


@dataclass
class PaperRow:
    title: str
    authors: list[str] = field(default_factory=list)
    affiliations: list[str] = field(default_factory=list)
    body: str = ""
    truncated: bool = False
    pdf_path: Path | None = None  # the original upload when it is a PDF


@dataclass
class ResearchOptions(Options):
    stamp_page_numbers: bool = False  # print the book's page number on original PDF pages


@dataclass
class _Plan:
    """One sheet of the finished book."""

    kind: str  # rl (drawn with reportlab) | pdf (copied from an original paper)
    page: Page | None = None
    paper: int | None = None
    pdf_page: int = 0
    text_page: int = 0
    folio: str = ""


class _ResearchRenderer(_Renderer):
    def __init__(self, data: BookData, papers: list[PaperRow], options: ResearchOptions) -> None:
        super().__init__(data, options)
        self.papers = papers
        self.opts = options
        self.readers: dict[int, PdfReader] = {}
        self.layouts: dict[int, list[list[tuple[Paragraph, float]]]] = {}
        self.plan: list[_Plan] = []

    # ---------------------------------------------------------- measuring
    def _open_pdfs(self) -> None:
        for index, paper in enumerate(self.papers):
            if not paper.pdf_path:
                continue
            try:
                reader = PdfReader(str(paper.pdf_path))
                if reader.is_encrypted and not reader.decrypt(""):
                    raise ValueError("password protected")
                if len(reader.pages) == 0:
                    raise ValueError("no pages")
                self.readers[index] = reader
            except Exception as exc:
                self.warnings.append(f"“{paper.title or paper.pdf_path.name}”: the original PDF could not be read ({exc}); its extracted text is used instead.")

    def _text_area(self) -> tuple[float, float]:
        """(top y of the writing area on a continuation page, its bottom y)."""
        scratch = canvas.Canvas(io.BytesIO(), pagesize=(PAGE_W, PAGE_H))
        self.c = scratch
        top = self.header()
        bottom = mm(self.t["page_bottom"]) + (mm(5) if self.t["footer_on"] else mm(2))
        return top, bottom

    def _paginate(self, paper: PaperRow) -> list[list[tuple[Paragraph, float]]]:
        t = self.t
        top, bottom = self._text_area()
        width = self.inner_w
        size = float(t["paper_body_size"])
        leading = size * float(t["paper_line_spacing"])
        title_size = float(t["paper_title_size"]) * 1.35
        blocks: list[tuple[Paragraph, float]] = []

        def para(text: str, style, after: float) -> None:
            blocks.append((Paragraph(escape(text).replace("\n", "<br/>"), style), after))

        para(self.s(paper.title or "Untitled paper"), _style(self.bold, title_size, title_size * 1.2, color=INK), size * 0.7)
        if paper.authors:
            para(self.s(", ".join(paper.authors)), _style(self.italic, size, leading), size * 0.3)
        if paper.affiliations:
            para(self.s("; ".join(paper.affiliations)), _style(self.regular, size * 0.9, leading * 0.9, color=MUTED), size * 1.2)
        body = self.s(paper.body.strip()) or "No text could be extracted from this paper."
        body_style = _style(self.regular, size, leading, align=4)
        for chunk in [p for p in body.replace("\r", "").split("\n") if p.strip()]:
            para(chunk, body_style, size * 0.6)
        if paper.truncated:
            para("The extracted text is truncated. The original paper is unchanged.", _style(self.italic, size * 0.9, leading, color=MUTED), 0)

        pages: list[list[tuple[Paragraph, float]]] = [[]]
        space = top - bottom
        for block, after in blocks:
            current = block
            while True:
                _, h = current.wrap(width, 100000)
                if h <= space or (not pages[-1] and h > top - bottom):
                    if h > space:  # a single block taller than a page: split it, or force it
                        parts = current.split(width, space)
                        if len(parts) == 2:
                            pages[-1].append((parts[0], 0))
                            pages.append([])
                            space = top - bottom
                            current = parts[1]
                            continue
                    pages[-1].append((current, after))
                    space -= h + after
                    break
                parts = current.split(width, space)
                if len(parts) == 2 and space > leading * 2:
                    pages[-1].append((parts[0], 0))
                    pages.append([])
                    space = top - bottom
                    current = parts[1]
                    continue
                if not pages[-1]:  # nothing fits even on an empty page: place it anyway
                    pages[-1].append((current, after))
                    space -= h + after
                    break
                pages.append([])
                space = top - bottom
        return pages

    # ---------------------------------------------------------- plan
    def build_plan(self) -> None:
        self._open_pdfs()
        counts: list[int] = []
        for index, paper in enumerate(self.papers):
            if index in self.readers:
                counts.append(len(self.readers[index].pages))
            else:
                self.layouts[index] = self._paginate(paper)
                counts.append(len(self.layouts[index]))

        fm = self.fm
        plan: list[_Plan] = [_Plan("rl", Page("cover"))]
        roman = 0
        if fm:
            roman += 1
            plan.append(_Plan("rl", Page("title", to_roman(roman))))
            for section in committee_sections(fm):
                count = len(self.committee_layout(section))
                for part in range(count):
                    roman += 1
                    plan.append(_Plan("rl", Page("committee", to_roman(roman), text=section, part=part + 1, parts=count)))
            parts = chunk_text(fm.get("preface", {}).get("text", ""), PREFACE_CHARS)
            for number, text in enumerate(parts):
                roman += 1
                plan.append(_Plan("rl", Page("preface", to_roman(roman), text=text, part=number + 1, parts=len(parts))))
            overrides = fm.get("toc", {}).get("ovr", {}) or {}
            entries: list[tuple[str, str]] = []
            first = 1
            for index, paper in enumerate(self.papers):
                override = (overrides.get(str(index + 1)) or "").strip()
                entries.append((override or paper.title or "Untitled paper", str(first)))
                first += counts[index]
            total = max(1, -(-len(entries) // CONTENTS_PER_PAGE))
            for part in range(total):
                roman += 1
                chunk = entries[part * CONTENTS_PER_PAGE : (part + 1) * CONTENTS_PER_PAGE]
                plan.append(_Plan("rl", Page("contents", to_roman(roman), items=chunk, part=part + 1, parts=total)))
        folio = 1
        for index in range(len(self.papers)):
            for number in range(counts[index]):
                if index in self.readers:
                    plan.append(_Plan("pdf", paper=index, pdf_page=number, folio=str(folio)))
                else:
                    plan.append(_Plan("rl", Page("paper", str(folio)), paper=index, text_page=number, folio=str(folio)))
                folio += 1
        if (len(plan) + 1) % 2 != 0:
            plan.append(_Plan("rl", Page("blank")))
        plan.append(_Plan("rl", Page("back")))
        if not self.opts.include_covers:
            plan = [item for item in plan if not (item.page and item.page.kind in ("cover", "back", "blank"))]
        self.plan = plan

    # ---------------------------------------------------------- drawing
    def _side(self, sheet: int) -> str:
        position = self.t["footer_position"]
        if position != "outer":
            return position
        return "left" if sheet % 2 == 1 else "right"

    def paper_page(self, item: _Plan, sheet: int) -> None:
        c = self.c
        y = self.header()
        self.footer(item.folio, self._side(sheet))
        c.setFillColor(INK)
        for block, after in self.layouts[item.paper][item.text_page]:
            _, h = block.wrap(self.inner_w, 100000)
            block.drawOn(c, self.side, y - h)
            y -= h + after

    def _stamp(self, item: _Plan, sheet: int) -> PageObject:
        buffer = io.BytesIO()
        stamp = canvas.Canvas(buffer, pagesize=(PAGE_W, PAGE_H))
        stamp.setFont(self.sans_regular, 8)
        stamp.setFillColor(MUTED)
        side = self._side(sheet)
        x = self.side if side == "left" else PAGE_W / 2 if side == "center" else PAGE_W - self.side
        (stamp.drawString if side == "left" else stamp.drawCentredString if side == "center" else stamp.drawRightString)(x, mm(8), item.folio)
        stamp.save()
        return PdfReader(io.BytesIO(buffer.getvalue())).pages[0]

    @staticmethod
    def _fit(writer: PdfWriter, src: PageObject) -> PageObject:
        """Append a blank A4 page to *writer* and draw *src* scaled to fit inside it.

        The blank page is created through the writer (not as a free-standing PageObject):
        merging into a page that is not attached to a writer is deprecated in pypdf 6 and
        removed in pypdf 7.
        """
        if src.rotation % 360:
            # Bake the /Rotate into the content so scaling below sees the page as displayed. The page
            # must belong to a writer for this (pypdf 7 removes the unattached form).
            src = PdfWriter().add_page(src)
            src.transfer_rotation_to_content()
        box = src.mediabox
        w, h = float(box.width), float(box.height)
        scale = min(PAGE_W / w, PAGE_H / h)
        dx = (PAGE_W - w * scale) / 2 - float(box.left) * scale
        dy = (PAGE_H - h * scale) / 2 - float(box.bottom) * scale
        page = writer.add_blank_page(width=PAGE_W, height=PAGE_H)
        page.merge_transformed_page(src, Transformation().scale(scale, scale).translate(dx, dy))
        return page

    def render_book(self) -> tuple[bytes, int]:
        self.build_plan()
        d = self.data
        # 1. Pages drawn with reportlab, in order.
        buffer = io.BytesIO()
        self.c = c = canvas.Canvas(buffer, pagesize=(PAGE_W, PAGE_H), pageCompression=1)
        # Progress counts every drawn page once, then every sheet again as it is assembled.
        drawn_total = sum(1 for item in self.plan if item.kind == "rl" and item.page is not None)
        total = drawn_total + len(self.plan)
        done = 0
        for sheet, item in enumerate(self.plan):
            if item.kind != "rl" or item.page is None:
                continue
            c.setFillColor(INK)
            c.setStrokeColor(INK)
            kind = item.page.kind
            if kind == "cover":
                self.cover(False)
            elif kind == "back":
                self.cover(True)
            elif kind == "title":
                self.title_page(item.page)
            elif kind == "committee":
                self.committee(item.page)
            elif kind == "preface":
                self.preface(item.page)
            elif kind == "contents":
                self.contents(item.page)
            elif kind == "paper":
                self.paper_page(item, sheet)
            c.showPage()
            done += 1
            self.report(done, total)
        c.save()
        drawn = PdfReader(io.BytesIO(buffer.getvalue()))

        # 2. Merge them with the original paper pages.
        writer = PdfWriter()
        cursor = 0
        for sheet, item in enumerate(self.plan):
            if item.kind == "rl":
                writer.add_page(drawn.pages[cursor])
                cursor += 1
            else:
                fitted = self._fit(writer, self.readers[item.paper].pages[item.pdf_page])
                if self.opts.stamp_page_numbers:
                    fitted.merge_page(self._stamp(item, sheet))
            done += 1
            self.report(done, total)
        names = {"cover": "Front cover", "title": "Title page", "committee": "Committee", "preface": "Preface", "contents": "Contents", "back": "Back cover"}
        seen: set[str] = set()
        papers_parent = None
        paper_seen: set[int] = set()
        for sheet, item in enumerate(self.plan):
            if item.page and item.page.kind in names and item.page.kind not in seen:
                seen.add(item.page.kind)
                writer.add_outline_item(names[item.page.kind], sheet)
            elif item.paper is not None and item.paper not in paper_seen:
                paper_seen.add(item.paper)
                if papers_parent is None:
                    papers_parent = writer.add_outline_item("Papers", sheet)
                writer.add_outline_item(self.s(self.papers[item.paper].title or "Untitled paper")[:120], sheet, parent=papers_parent)
        writer.add_metadata(
            {"/Title": self.s(d.conference_title), "/Author": self.s(d.conference_org or d.conference_title), "/Subject": f"Proceedings, {d.conference_year}", "/Creator": "ConferenceBookManager"}
        )
        out = io.BytesIO()
        writer.write(out)
        return out.getvalue(), len(self.plan)


def render_research_book(
    data: BookData, papers: list[PaperRow], options: ResearchOptions | None = None, progress=None
) -> tuple[bytes, int, list[str]]:
    """Return (pdf_bytes, page_count, warnings). *progress(done, total)* may be given; raising from it stops rendering."""
    renderer = _ResearchRenderer(data, papers, options or ResearchOptions())
    renderer.on_progress = progress
    pdf, count = renderer.render_book()
    return pdf, count, renderer.warnings
