"""The Poster Book PDF renderer, tested on its own (needs only reportlab, Pillow and pypdf)."""

from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from pypdf import PdfReader

from app.poster_book_pdf import BookData, Options, PosterRow, build_pages, chunk_text, render_poster_book, safe, to_roman

FRONT = {
    "cover": {"title": "Cover Title", "year": "2026", "org": "Org"},
    "title": {"pre": "Proceedings of the", "title": "Title Page Heading", "year": "2026", "by": "Edited by A", "org": "Org\nCity"},
    "org": {"text": "# Chairs\nDr. A | Chair"},
    "tpc": {"text": "Dr. X\nDr. Y"},
    "preface": {"text": "\n".join(f"Paragraph {i}. " + "Words go here. " * 40 for i in range(12))},
    "toc": {"heading": "Contents", "ovr": {"2": "Overridden contents title"}},
}


def _image(path: Path, size: tuple[int, int] = (800, 1100), fmt: str = "PNG") -> Path:
    Image.new("RGB", size, (30, 90, 160)).save(path, fmt)
    return path


def _book(tmp_path: Path, count: int = 4, front: dict | None = FRONT) -> BookData:
    posters = [
        PosterRow(f"Poster {i} title", "A. One; B. Two", "Physics", "An abstract. " * 20, i, _image(tmp_path / f"p{i}.png"))
        for i in range(1, count + 1)
    ]
    return BookData("Conf", 2026, "Org", {"publisher": "Press", "venue": "Dhaka", "date": "March", "isbn": "978-0"}, front, {"footer_text": "Footer"}, posters)


def test_every_poster_is_an_image_page_then_an_information_page(tmp_path: Path) -> None:
    kinds = [page.kind for page in build_pages(_book(tmp_path), Options())]
    first = kinds.index("poster")
    assert first % 2 == 1  # posters open on a left-hand page
    assert kinds[first : first + 8] == ["poster", "info"] * 4
    assert kinds[0] == "cover" and kinds[-1] == "back" and len(kinds) % 2 == 0


def test_the_pdf_has_the_expected_pages_and_text(tmp_path: Path) -> None:
    pdf, count = render_poster_book(_book(tmp_path))
    reader = PdfReader(BytesIO(pdf))
    assert len(reader.pages) == count
    text = [page.extract_text() for page in reader.pages]
    assert "Cover Title" in " ".join(text[0].split())
    assert any("Overridden contents title" in page for page in text)
    info = next(page for page in text if "Poster 3 title" in page and "Conference details" in page)
    assert "A. One" in info and "Physics" in info and "Dhaka" in info


def test_page_size_is_a4(tmp_path: Path) -> None:
    pdf, _ = render_poster_book(_book(tmp_path, 1))
    box = PdfReader(BytesIO(pdf)).pages[0].mediabox
    assert round(float(box.width)) == 595 and round(float(box.height)) == 842


def test_options_remove_front_matter_and_covers(tmp_path: Path) -> None:
    _, count = render_poster_book(_book(tmp_path, 3), Options(include_front_matter=False, include_covers=False))
    assert count == 6


def test_a_book_without_front_matter_data_still_renders(tmp_path: Path) -> None:
    _, count = render_poster_book(_book(tmp_path, 2, front=None))
    assert count == 6  # cover, two poster spreads, back cover


def test_unreadable_image_does_not_fail_the_book(tmp_path: Path) -> None:
    data = _book(tmp_path, 2)
    (tmp_path / "p1.png").write_bytes(b"not an image")
    pdf, count = render_poster_book(data)
    assert len(PdfReader(BytesIO(pdf)).pages) == count


def test_outline_lists_sections_and_posters(tmp_path: Path) -> None:
    reader = PdfReader(BytesIO(render_poster_book(_book(tmp_path))[0]))
    top = [item.title for item in reader.outline if not isinstance(item, list)]
    assert top[0] == "Front cover" and "Posters" in top and top[-1] == "Back cover"


def test_helpers() -> None:
    assert [to_roman(n) for n in (1, 4, 6, 9, 12)] == ["i", "iv", "vi", "ix", "xii"]
    assert chunk_text("", 100) == []
    parts = chunk_text("\n".join("x" * 60 for _ in range(10)), 150)
    assert len(parts) > 1 and all(len(part) <= 150 + 62 for part in parts)
    assert safe("café – 漢", False) == "café – ?" and safe("café – 漢", True) == "café – 漢"


@pytest.mark.parametrize("family", ["serif", "sans"])
def test_both_font_families_render(tmp_path: Path, family: str) -> None:
    data = _book(tmp_path, 1)
    data.template = {"paper_font_family": family}
    pdf, _ = render_poster_book(data)
    assert pdf.startswith(b"%PDF")


# --- The cover picture's position and zoom (the template's "adjust picture" controls) ----------------
from app.poster_book_pdf import cover_image_box, draw_image_cover  # noqa: E402


def test_cover_image_box_matches_the_preview_maths() -> None:
    # A 1000 x 500 landscape picture on a 100 x 200 portrait page: height decides, so 400 x 200.
    assert cover_image_box(1000, 500, 100, 200) == (-150.0, 0.0, 400.0, 200.0)  # centred
    assert cover_image_box(1000, 500, 100, 200, x=0)[0] == 0.0  # left edge on the page's left edge
    assert cover_image_box(1000, 500, 100, 200, x=100)[0] == -300.0  # right edge on the page's right edge
    left, bottom, width, height = cover_image_box(1000, 500, 100, 200, x=50, y=0, zoom=200)
    assert (width, height) == (800.0, 400.0)
    assert left == -350.0
    assert bottom == -200.0  # y=0 keeps the picture's top edge on the page's top edge (PDF y grows upwards)
    assert cover_image_box(1000, 500, 100, 200, y=100, zoom=200)[1] == 0.0
    # Out-of-range values are clamped rather than leaving a gap on the page.
    assert cover_image_box(1000, 500, 100, 200, x=-20, y=140, zoom=50) == cover_image_box(1000, 500, 100, 200, x=0, y=100, zoom=100)


class _Canvas:
    def __init__(self) -> None:
        self.images: list[tuple] = []

    def saveState(self) -> None: ...
    def restoreState(self) -> None: ...
    def clipPath(self, *args, **kwargs) -> None: ...

    def beginPath(self):
        class _Path:
            def rect(self, *args) -> None: ...
        return _Path()

    def drawImage(self, image, x, y, w, h, **kwargs) -> None:
        self.images.append((image, x, y, w, h))


def test_draw_image_cover_uses_position_and_zoom(tmp_path: Path) -> None:
    picture = _image(tmp_path / "wide.png", (1000, 500))
    canvas = _Canvas()
    assert draw_image_cover(canvas, picture, 100, 200, x=0, y=50, zoom=150)
    _, left, bottom, width, height = canvas.images[0]
    assert (left, width, height) == (0.0, 600.0, 300.0)
    assert bottom == -50.0


def test_draw_image_cover_turns_phone_photos_upright(tmp_path: Path) -> None:
    # Stored 400 x 200 with EXIF "rotate 90": browsers show it 200 x 400, and so must the PDF.
    path = tmp_path / "phone.jpg"
    exif = Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (400, 200), (200, 40, 40)).save(path, "JPEG", exif=exif)
    canvas = _Canvas()
    assert draw_image_cover(canvas, path, 100, 200)
    _, left, bottom, width, height = canvas.images[0]
    assert (width, height) == (100.0, 200.0)  # portrait now fills the portrait page exactly
    assert (left, bottom) == (0.0, 0.0)


def test_cover_position_and_zoom_reach_the_pdf(tmp_path: Path, monkeypatch) -> None:
    from app import poster_book_pdf

    calls: list[tuple] = []
    real = poster_book_pdf.draw_image_cover

    def spy(c, path, w, h, x=50, y=50, zoom=100):
        calls.append((x, y, zoom))
        return real(c, path, w, h, x, y, zoom)

    monkeypatch.setattr(poster_book_pdf, "draw_image_cover", spy)
    book = _book(tmp_path, 1)
    book.cover_image = _image(tmp_path / "cover.png", (1200, 600))
    book.template = {**book.template, "cover_image_x": 0, "cover_image_y": 30, "cover_image_zoom": 180}
    pdf, _ = render_poster_book(book)
    assert calls == [(0, 30, 180)]  # front cover only; the back cover has no picture
    assert "Cover Title" in " ".join(PdfReader(BytesIO(pdf)).pages[0].extract_text().split())
