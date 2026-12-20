"""Layout of the printed books: nothing runs past the page margins or into other text, and the
committee pages are typeset (title, group headings, name and role columns) and never drop a name."""

from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from pypdf import PdfReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas as rl_canvas

from app.poster_book_pdf import (
    PAGE_W,
    TEMPLATE_DEFAULTS,
    BookData,
    Options,
    PosterRow,
    _Renderer,
    fit_lines,
    mm,
    parse_committee,
    render_poster_book_with_warnings,
    wrap_lines,
)
from app.research_book_pdf import PaperRow, ResearchOptions, render_research_book

LONG_TITLE = "International Conference on Sustainable Engineering and Technology for Rural Development"
LONG_ORG = (
    "# Chief Patrons\n"
    "Prof. (Dr.) Suresh Gosavi | Hon'ble Vice-Chancellor, Savitribai Phule Pune University, Pune, Maharashtra, India\n"
    "# Organizing Committee\n"
    "Dr. Prashant Bhalchandra Deshmukh-Kulkarni | Professor and Head, Department of Electronics and Telecommunication Engineering\n"
    "Ms. Aishwarya Pawar | Convener\n"
    "AVeryLongNameWithoutAnySpacesThatMustStillStayInsideThePageMarginsWhenPrinted | Member"
)
LONG_TPC = "Dr. A. One\nDr. B. Two, Indian Institute of Technology Bombay\nProf. C. Three, National Institute of Technology Karnataka Surathkal"


class _Recorder(rl_canvas.Canvas):
    """A reportlab canvas that also records where every single-line string lands."""

    spans: list[tuple[int, float, float, float, str]] = []

    def _record(self, x0: float, y: float, text: str, char_space: float) -> None:
        width = stringWidth(text, self._fontname, self._fontsize) + char_space * len(text)
        type(self).spans.append((self.getPageNumber(), x0, x0 + width, y, text))

    def drawString(self, x, y, text, *args, **kwargs):
        self._record(x, y, text, kwargs.get("charSpace", 0))
        return super().drawString(x, y, text, *args, **kwargs)

    def drawRightString(self, x, y, text, *args, **kwargs):
        self._record(x - stringWidth(text, self._fontname, self._fontsize), y, text, 0)
        return super().drawRightString(x, y, text, *args, **kwargs)

    def drawCentredString(self, x, y, text, *args, **kwargs):
        self._record(x - stringWidth(text, self._fontname, self._fontsize) / 2, y, text, 0)
        return super().drawCentredString(x, y, text, *args, **kwargs)


@pytest.fixture
def recorder(monkeypatch):
    _Recorder.spans = []
    monkeypatch.setattr(rl_canvas, "Canvas", _Recorder)
    return _Recorder


def _image(path: Path, size=(800, 1100)) -> Path:
    Image.new("RGB", size, (30, 90, 160)).save(path, "PNG")
    return path


def _front(org: str = LONG_ORG, tpc: str = LONG_TPC, photo: bool = False) -> dict:
    return {
        "cover": {"title": LONG_TITLE, "year": "2026", "org": "Org"},
        "title": {"pre": "Proceedings of the", "title": LONG_TITLE, "year": "2026", "by": "Edited by A", "org": "Org"},
        "org": {"text": org},
        "tpc": {"text": tpc},
        "preface": {"text": "A short preface."},
        "toc": {"heading": "Contents"},
        "committee_image_enabled": photo,
    }


def _data(tmp_path: Path, front: dict | None = None, template: dict | None = None, posters: int = 2, **extra) -> BookData:
    rows = [
        PosterRow(
            f"Design and Implementation of an IoT-Enabled Smart Irrigation System for Semi-Arid Regions {i}",
            "Dr. Prashant Bhalchandra Deshmukh-Kulkarni; Ms. Aishwarya Ramchandra Pawar",
            "Department of Electronics and Telecommunication Engineering",
            "Contact prashant.deshmukh-kulkarni@electronics.sppu-affiliated-college.example.edu for the data. " * 3,
            i,
            _image(tmp_path / f"p{i}.png"),
        )
        for i in range(1, posters + 1)
    ]
    template = {
        "header_conf": LONG_TITLE,
        "header_org": "Savitribai Phule Pune University, Pune",
        "header_year": "2026",
        "footer_text": f"Proceedings of the {LONG_TITLE}, Pune, India, 2026",
        **(template or {}),
    }
    return BookData(LONG_TITLE, 2026, "Org", {"venue": "Pune", "date": "March"}, front or _front(), template, rows, **extra)


def _assert_inside_and_apart(spans) -> None:
    side = mm(TEMPLATE_DEFAULTS["page_side"])
    for page, x0, x1, _, text in spans:
        assert x0 >= side - 0.5 and x1 <= PAGE_W - side + 0.5, f"page {page}: {text!r} runs from {x0:.1f} to {x1:.1f}"
    for index, (page, x0, x1, y, text) in enumerate(spans):
        for other_page, ox0, ox1, oy, other in spans[index + 1 :]:
            if other_page == page and abs(oy - y) < 5 and min(x1, ox1) - max(x0, ox0) > 0.5:
                pytest.fail(f"page {page}: {text!r} overlaps {other!r}")


@pytest.mark.parametrize("position", ["outer", "left", "center", "right"])
def test_long_committee_header_and_footer_text_stays_inside_the_margins(tmp_path: Path, recorder, position: str) -> None:
    render_poster_book_with_warnings(_data(tmp_path, template={"footer_position": position}), Options())
    _assert_inside_and_apart(recorder.spans)


def test_research_book_committee_header_and_footer_stay_inside_the_margins(tmp_path: Path, recorder) -> None:
    paper = PaperRow(title="A study " * 12, authors=["A. Author"], affiliations=["Some University"], body="Body text. " * 300)
    render_research_book(_data(tmp_path, posters=0), [paper], ResearchOptions())
    _assert_inside_and_apart(recorder.spans)


def test_committee_pages_have_titles_group_headings_names_and_roles(tmp_path: Path) -> None:
    data = _data(tmp_path)
    renderer = _Renderer(data, Options())
    committee = [page for page in renderer.pages if page.kind == "committee"]
    assert [(page.text, page.label) for page in committee] == [("org", "ii"), ("tpc", "iii")]
    pdf, _ = renderer.render()
    text = [" ".join(page.extract_text().split()) for page in PdfReader(BytesIO(pdf)).pages]
    org, tpc = text[2], text[3]
    assert org.startswith("Organizing Committee") and "CHIEF PATRONS" in org and "Prof. (Dr.) Suresh Gosavi" in org
    assert "Hon'ble Vice-Chancellor" in org and "Convener" in org
    assert tpc.startswith("Technical Programme Committee") and "Prof. C. Three" in tpc


def test_only_committee_sections_with_text_get_a_page(tmp_path: Path) -> None:
    renderer = _Renderer(_data(tmp_path, front=_front(tpc="")), Options())
    assert [page.text for page in renderer.pages if page.kind == "committee"] == ["org"]
    renderer = _Renderer(_data(tmp_path, front=_front(org="", tpc="")), Options())
    assert not [page for page in renderer.pages if page.kind == "committee"]


def test_a_committee_too_long_for_one_page_continues_without_dropping_names(tmp_path: Path) -> None:
    names = [f"Prof. Reviewer {n:03d}, University {n}" for n in range(1, 241)]
    org = "\n".join(f"# Group {g}\n" + "\n".join(f"Dr. Member {g}-{n} | Professor, Department of Physics" for n in range(30)) for g in range(4))
    data = _data(tmp_path, front=_front(org=org, tpc="\n".join(names)))
    renderer = _Renderer(data, Options())
    committee = [page for page in renderer.pages if page.kind == "committee"]
    assert len(committee) > 2
    assert [page.label for page in renderer.pages if page.label and not page.label.isdigit()][: len(committee) + 1] == [
        "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"
    ][: len(committee) + 1]
    pdf, count = renderer.render()
    reader = PdfReader(BytesIO(pdf))
    assert len(reader.pages) == count
    text = " ".join(" ".join(reader.pages[i].extract_text().split()) for i in range(2, 2 + len(committee)))
    assert all(name in text for name in names)
    assert all(f"Dr. Member {g}-{n}" in text for g in range(4) for n in range(30))
    assert "(continued)" in text


def test_the_committee_photo_is_printed_after_the_last_committee_list(tmp_path: Path) -> None:
    photo = _image(tmp_path / "committee.png", (1600, 900))
    data = _data(tmp_path, front=_front(photo=True), committee_image=photo)
    pdf, _, warnings = render_poster_book_with_warnings(data, Options())
    reader = PdfReader(BytesIO(pdf))
    assert not warnings
    assert len(reader.pages[2].images) == 0 and len(reader.pages[3].images) == 1  # on the programme committee page


def test_an_unreadable_committee_photo_is_reported_not_fatal(tmp_path: Path) -> None:
    photo = tmp_path / "committee.png"
    photo.write_bytes(b"not an image")
    _, _, warnings = render_poster_book_with_warnings(_data(tmp_path, front=_front(photo=True), committee_image=photo), Options())
    assert any("committee photo could not be read" in warning for warning in warnings)


def test_an_abstract_too_long_for_the_details_page_is_shortened_with_a_warning(tmp_path: Path) -> None:
    data = _data(tmp_path, posters=1)
    data.posters[0].abstract = "A very long abstract sentence that keeps going. " * 400
    pdf, _, warnings = render_poster_book_with_warnings(data, Options(include_front_matter=False, include_covers=False))
    assert any("abstract is too long" in warning for warning in warnings)
    reader = PdfReader(BytesIO(pdf))
    footer_top = mm(TEMPLATE_DEFAULTS["page_bottom"])
    lowest: list[float] = []

    def visit(text, cm, tm, font, size):
        if text.strip() and size > 8.3:  # body text (the footer is 8 pt or smaller)
            lowest.append(tm[5] * cm[3] + cm[5])

    reader.pages[1].extract_text(visitor_text=visit)
    assert lowest and min(lowest) > footer_top


def test_an_ordinary_details_page_is_not_shortened(tmp_path: Path) -> None:
    _, _, warnings = render_poster_book_with_warnings(_data(tmp_path, posters=1), Options())
    assert warnings == []


def test_text_helpers_break_long_words_and_shorten_only_when_needed() -> None:
    lines = wrap_lines("see https://example.org/a-very-long-path-without-any-spaces-at-all-in-it", "Helvetica", 10, 80)
    assert all(stringWidth(line, "Helvetica", 10) <= 80 for line in lines) and len(lines) > 2
    assert "".join(lines).replace(" ", "") == "seehttps://example.org/a-very-long-path-without-any-spaces-at-all-in-it"
    fitted, size = fit_lines("Short", "Helvetica", (8, 7), 100, 2)
    assert fitted == ["Short"] and size == 8
    fitted, size = fit_lines("word " * 200, "Helvetica", (8, 7), 100, 2)
    assert len(fitted) == 2 and fitted[-1].endswith("…") and size == 7
    assert all(stringWidth(line, "Helvetica", 7) <= 100 for line in fitted)


def test_committee_text_is_parsed_like_the_editor() -> None:
    assert parse_committee("Dr. A | Chair\n\n# Members\nDr. B\nDr. C | Role | extra\n# Empty") == [
        ("", [("Dr. A", "Chair")]),
        ("Members", [("Dr. B", ""), ("Dr. C", "Role | extra")]),
        ("Empty", []),
    ]
