"""Regression tests for poster-book PDF efficiency (BUG-PERF-001 / BUG-PERF-002).

Pure Python: uses only temporary files, no database and no production data.
"""

from __future__ import annotations

import hashlib

import pypdf
from PIL import Image

from app import poster_book_pdf as pdfmod
from app.poster_book_pdf import BookData, PosterRow, render_poster_book


def _jpeg(path, size=(400, 560), colour=(200, 40, 40)):
    Image.new("RGB", size, colour).save(path, "JPEG", quality=90)
    return path


def _book(tmp_path, pages=3, logos=True):
    posters = [PosterRow(title=f"P{i}", image_path=_jpeg(tmp_path / f"p{i}.jpg", colour=(40 * i, 90, 200))) for i in range(pages)]
    logo_paths = {}
    if logos:
        for slot in ("left", "center", "right"):
            Image.new("RGB", (120, 60), (10, 120, 10)).save(tmp_path / f"{slot}.png")
            logo_paths[slot] = tmp_path / f"{slot}.png"
    return BookData(conference_title="T", conference_year=2026, posters=posters, logos=logo_paths,
                    template={**pdfmod.TEMPLATE_DEFAULTS, "header_conf": "C"})


def test_poster_jpeg_embedded_unchanged_and_not_ascii85(tmp_path):
    data = _book(tmp_path, logos=False)
    pdf, _ = render_poster_book(data)
    open(tmp_path / "o.pdf", "wb").write(pdf)
    reader = pypdf.PdfReader(str(tmp_path / "o.pdf"))
    sources = {hashlib.md5(p.image_path.read_bytes()).hexdigest() for p in data.posters}
    found = set()
    for page in reader.pages:
        for obj in page["/Resources"].get("/XObject", {}).values():
            obj = obj.get_object()
            if obj.get("/Subtype") == "/Image" and obj["/Width"] == 400:
                assert list(obj["/Filter"]) == ["/DCTDecode"]  # no /ASCII85Decode wrapper
                found.add(hashlib.md5(obj._data).hexdigest())
    assert found == sources  # full quality: original JPEG bytes, byte for byte


def test_header_logo_decoded_once_per_book(tmp_path, monkeypatch):
    data = _book(tmp_path, pages=6, logos=True)
    calls = []
    real = pdfmod._reader
    monkeypatch.setattr(pdfmod, "_reader", lambda p: (calls.append(p), real(p))[1])
    _, page_count = render_poster_book(data)
    assert page_count > 6  # logos are drawn on many pages
    for logo in data.logos.values():
        assert calls.count(logo) == 1


def test_page_count_and_size_unchanged(tmp_path):
    pdf, count = render_poster_book(_book(tmp_path, pages=2))
    open(tmp_path / "o.pdf", "wb").write(pdf)
    reader = pypdf.PdfReader(str(tmp_path / "o.pdf"))
    assert len(reader.pages) == count
    assert [round(float(x), 1) for x in reader.pages[0].mediabox[2:]] == [595.3, 841.9]  # A4


def test_long_preface_is_not_silently_truncated():
    """BUG-DATA-001: text beyond 8 pages used to be dropped without warning."""
    text = "\n".join("w" * 1200 for _ in range(50))  # worst-case packing: one paragraph per page
    chunks = pdfmod.chunk_text(text, pdfmod.PREFACE_CHARS)
    assert sum(len(c.replace("\n\n", "")) for c in chunks) == 50 * 1200
    assert len(chunks) > 8
