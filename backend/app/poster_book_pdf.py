"""Renders a Poster Book as a print-ready A4 PDF.

This module is plain Python (reportlab + Pillow). It knows nothing about the database or the web
framework: it receives already-loaded data and returns PDF bytes, so it can be tested on its own.

Page order matches the on-screen Preview and Structure screens exactly:
cover, then front matter (title page, committee, preface, contents), then each poster as a
spread (image on the left page, its details on the right page), then the back cover. A blank page
is added when needed so posters open on a left-hand page and the back cover lands on its own.
"""

from __future__ import annotations

import io
import os
from dataclasses import dataclass, field
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image, ImageOps
from reportlab import rl_config
from reportlab.lib.colors import Color, HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph

# reportlab wraps every embedded JPEG in ASCII85 by default: ~25% larger output and a CPU-heavy encode
# (pure Python when the C accelerator is absent). The JPEG bytes are embedded unchanged either way, so
# image quality is identical. Set once at import (not per render) so concurrent renders cannot race on it.
rl_config.useA85 = 0

MM = 72 / 25.4
PAGE_W, PAGE_H = A4
PREFACE_CHARS = 2300
CONTENTS_PER_PAGE = 16
# Must equal the frontend cap in lib/poster-book-pages.ts. FRONT_MATTER_TEXT_MAX_CHARS (schemas.py) is chosen so
# valid text can never exceed this: every chunk but the last holds at least ~PREFACE_CHARS/2 characters.
MAX_PREFACE_PAGES = 60
INK = HexColor("#111111")
MUTED = HexColor("#555555")
RULE = HexColor("#d8d8d4")
CHIP_BG = HexColor("#e1ecfb")
CHIP_FG = HexColor("#1d4f9c")

TEMPLATE_DEFAULTS: dict = {
    "page_top": 18, "page_bottom": 28, "page_side": 20, "paper_font_family": "serif",
    "paper_title_size": 14, "paper_body_size": 10, "paper_line_spacing": 1.4,
    "header_on": True, "header_conf": "", "header_org": "", "header_year": "", "header_rule": True,
    "header_logos": True, "header_left_logo": True, "header_center_logo": True, "header_right_logo": True,
    "header_logo_size": 14, "footer_on": True, "footer_text": "", "footer_position": "outer", "footer_rule": True,
    "toc_leaders": True, "toc_numbers": True, "toc_size": 10, "cover_title_size": 28, "cover_text_size": 12,
    "cover_text_align": "center", "cover_overlay": 45, "cover_image_x": 50, "cover_image_y": 50, "cover_image_zoom": 100,
}


@dataclass
class PosterRow:
    title: str
    authors: str = ""
    department: str = ""
    abstract: str = ""
    number: int | None = None  # the CSV "page" column, shown as the poster number
    image_path: Path | None = None


@dataclass
class BookData:
    conference_title: str
    conference_year: int
    conference_org: str = ""
    meta: dict = field(default_factory=dict)  # book metadata (publisher, venue, date, isbn, ...)
    front: dict | None = None  # front matter content ("fm"); None leaves the front pages out
    template: dict = field(default_factory=dict)  # formatting template settings
    posters: list[PosterRow] = field(default_factory=list)
    cover_image: Path | None = None
    logos: dict[str, Path] = field(default_factory=dict)  # "left" | "center" | "right"
    committee_image: Path | None = None  # optional photo printed after the committee lists


@dataclass
class Options:
    include_front_matter: bool = True
    include_covers: bool = True


@dataclass
class Page:
    kind: str  # cover | title | committee | preface | contents | poster | info | blank | back
    label: str = ""
    poster: PosterRow | None = None
    pos: int = 0
    text: str = ""
    part: int = 1
    parts: int = 1
    items: list[tuple[str, str]] = field(default_factory=list)


# ------------------------------------------------------------------ page sequence


def to_roman(value: int) -> str:
    out = ""
    for size, text in ((10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while value >= size:
            out += text
            value -= size
    return out


def chunk_text(text: str, limit: int) -> list[str]:
    clean = text.strip()
    if not clean:
        return []
    chunks: list[str] = []
    current = ""
    for paragraph in [p for p in clean.replace("\r", "").split("\n") if p != ""]:
        if current and len(current) + len(paragraph) + 2 > limit:
            chunks.append(current)
            current = ""
        current = f"{current}\n\n{paragraph}" if current else paragraph
    if current:
        chunks.append(current)
    return chunks[:MAX_PREFACE_PAGES]


COMMITTEE_SECTIONS = ("org", "tpc")  # organizing committee page(s), then technical programme committee page(s)


def committee_sections(fm: dict | None) -> list[str]:
    """The committee sections that get pages: each one whose text is not empty, in book order."""
    if not fm:
        return []
    return [key for key in COMMITTEE_SECTIONS if str((fm.get(key) or {}).get("text") or "").strip()]


def build_pages(data: BookData, options: Options, committee_pages=None) -> list[Page]:
    """The page sequence. *committee_pages(section)* says how many pages a committee section needs (1 if not given)."""
    fm = data.front if options.include_front_matter else None
    pages = [Page("cover")]
    roman = 0
    if fm:
        roman += 1
        pages.append(Page("title", to_roman(roman)))
        for section in committee_sections(fm):
            count = max(1, committee_pages(section)) if committee_pages else 1
            for part in range(count):
                roman += 1
                pages.append(Page("committee", to_roman(roman), text=section, part=part + 1, parts=count))
        parts = chunk_text(fm.get("preface", {}).get("text", ""), PREFACE_CHARS)
        for index, text in enumerate(parts):
            roman += 1
            pages.append(Page("preface", to_roman(roman), text=text, part=index + 1, parts=len(parts)))
        overrides = fm.get("toc", {}).get("ovr", {}) or {}
        entries = []
        for index, poster in enumerate(data.posters):
            override = (overrides.get(str(index + 1)) or "").strip()
            entries.append((override or poster.title, str(2 * index + 1)))
        total = max(1, -(-len(entries) // CONTENTS_PER_PAGE))
        for part in range(total):
            roman += 1
            pages.append(
                Page("contents", to_roman(roman), items=entries[part * CONTENTS_PER_PAGE : (part + 1) * CONTENTS_PER_PAGE], part=part + 1, parts=total)
            )
    if len(pages) % 2 == 0:
        pages.append(Page("blank"))  # posters open on a left-hand page
    for index, poster in enumerate(data.posters):
        pages.append(Page("poster", str(2 * index + 1), poster=poster, pos=index + 1))
        pages.append(Page("info", str(2 * index + 2), poster=poster, pos=index + 1))
    pages.append(Page("back"))
    if not options.include_covers:
        pages = [page for page in pages if page.kind not in ("cover", "back", "blank")]
    return pages


# ------------------------------------------------------------------ fonts

_FONT_CACHE: dict[str, tuple[str, str, str, bool]] = {}
# Search order: an explicit PDF_FONT_DIR, the DejaVu fonts bundled with the app (so every server
# and developer machine, including Windows, prints non-Latin text), then common system folders.
_BUNDLED_FONTS = str(Path(__file__).resolve().parent / "fonts")
_DEJAVU_DIRS = tuple(
    folder
    for folder in (
        os.environ.get("PDF_FONT_DIR", ""),
        _BUNDLED_FONTS,
        "/usr/share/fonts/truetype/dejavu",
        "/usr/share/fonts/dejavu",
        "/usr/share/fonts/TTF",
        "/Library/Fonts",
    )
    if folder
)


def _find(names: tuple[str, ...]) -> Path | None:
    for folder in _DEJAVU_DIRS:
        for name in names:
            candidate = Path(folder) / name
            if candidate.is_file():
                return candidate
    return None


def fonts(family: str) -> tuple[str, str, str, bool]:
    """(regular, bold, italic, unicode). DejaVu is used when installed (wide Unicode coverage); otherwise the
    built-in Times/Helvetica, which only cover Western European text."""
    if family in _FONT_CACHE:
        return _FONT_CACHE[family]
    serif = family != "sans"
    names = (
        ("DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf", "DejaVuSerif-Italic.ttf")
        if serif
        else ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf")
    )
    paths = [_find((name,)) for name in names]
    if all(paths):
        tag = "CBMSerif" if serif else "CBMSans"
        for suffix, path in zip(("", "-Bold", "-Italic"), paths):
            if f"{tag}{suffix}" not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont(f"{tag}{suffix}", str(path)))
        result = (tag, f"{tag}-Bold", f"{tag}-Italic", True)
    elif serif:
        result = ("Times-Roman", "Times-Bold", "Times-Italic", False)
    else:
        result = ("Helvetica", "Helvetica-Bold", "Helvetica-Oblique", False)
    _FONT_CACHE[family] = result
    return result


_GLYPH_CACHE: dict[tuple[str, str], bool] = {}


def _has_glyph(font_name: str, char: str) -> bool:
    """Whether the registered TrueType font *font_name* can draw *char*."""
    key = (font_name, char)
    if key not in _GLYPH_CACHE:
        try:
            face = pdfmetrics.getFont(font_name).face
            _GLYPH_CACHE[key] = ord(char) in getattr(face, "charToGlyph", {})
        except Exception:  # core fonts have no face mapping; safe() already handles them
            _GLYPH_CACHE[key] = True
    return _GLYPH_CACHE[key]


def safe(text: str, unicode_ok: bool) -> str:
    """Core PDF fonts cannot draw characters outside Windows-1252, so they become '?' instead of broken boxes."""
    text = (text or "").replace("\r", "")
    return text if unicode_ok else text.encode("cp1252", "replace").decode("cp1252")


# ------------------------------------------------------------------ drawing helpers


def mm(value: float) -> float:
    return value * MM


def _reader(path: Path) -> ImageReader | None:
    try:
        with Image.open(path) as image:
            image.load()
        return ImageReader(str(path))
    except Exception:  # unreadable image: the page is drawn without it rather than failing the whole book
        return None


def _checked_size(path: Path) -> tuple[int, int] | None:
    """(width, height) if the whole image decodes, else None.

    JPEGs are decoded at 1/8 scale: the full stream is still read (so damage is still caught)
    at a fraction of the time and memory of a full decode.
    """
    try:
        with Image.open(path) as image:
            size = image.size
            if image.format == "JPEG":
                image.draft("RGB", (max(1, size[0] // 8), max(1, size[1] // 8)))
            image.load()
        return size if size[0] > 0 and size[1] > 0 else None
    except Exception:  # unreadable image: the page is drawn without it rather than failing the whole book
        return None


def draw_image_fit(c, path: Path | None, x: float, y: float, w: float, h: float) -> bool:
    """Draw an image as large as possible inside the box without cropping, centred.

    The file path (not an ImageReader) is handed to reportlab: with a reader, reportlab decodes
    the whole image to raw RGB just to compute a cache key, even though JPEGs are then embedded
    unchanged. That doubled the time per poster and held ~26 MB of pixels per A4 poster.
    """
    size = _checked_size(path) if path else None
    if size is None:
        return False
    iw, ih = size
    scale = min(w / iw, h / ih)
    dw, dh = iw * scale, ih * scale
    c.drawImage(str(path), x + (w - dw) / 2, y + (h - dh) / 2, dw, dh, mask="auto")
    return True


def cover_image_box(iw: float, ih: float, w: float, h: float, x: float = 50, y: float = 50, zoom: float = 100) -> tuple[float, float, float, float]:
    """Where a cover picture lands on a w x h page: (left, bottom, width, height) in page units.

    The picture first just covers the page (like CSS object-fit: cover), is then enlarged by zoom
    percent, and x/y (0-100) pick which part shows: 0 puts the picture's left/top edge on the page's,
    100 its right/bottom edge, 50 centres it. The previews in the browser use the same maths
    (object-position x% y%, scale(zoom), transform-origin x% y%), so the PDF matches what was set.
    """
    px = min(max(float(x), 0.0), 100.0) / 100
    py = min(max(float(y), 0.0), 100.0) / 100
    scale = max(w / iw, h / ih) * max(float(zoom), 100.0) / 100
    dw, dh = iw * scale, ih * scale
    return (w - dw) * px, (h - dh) * (1 - py), dw, dh


def _cover_source(path: Path, size: tuple[int, int]):
    """The image to draw and its upright size: phone photos often store their rotation in EXIF,
    which browsers apply and reportlab does not."""
    try:
        with Image.open(path) as image:
            orientation = image.getexif().get(0x0112, 1)
            if orientation in (None, 1):
                return str(path), size
            upright = ImageOps.exif_transpose(image)
            upright.load()
            return ImageReader(upright), upright.size
    except Exception:  # keep the plain file if the EXIF data cannot be read
        return str(path), size


def draw_image_cover(c, path: Path | None, w: float, h: float, x: float = 50, y: float = 50, zoom: float = 100) -> bool:
    size = _checked_size(path) if path else None
    if size is None:
        return False
    reader, (iw, ih) = _cover_source(path, size)
    left, bottom, dw, dh = cover_image_box(iw, ih, w, h, x, y, zoom)
    c.saveState()
    clip = c.beginPath()
    clip.rect(0, 0, w, h)
    c.clipPath(clip, stroke=0, fill=0)
    c.drawImage(reader, left, bottom, dw, dh, mask="auto")
    c.restoreState()
    return True


def draw_wrapped(c, text: str, font: str, size: float, x: float, y_top: float, width: float, leading: float, align: str = "left") -> float:
    """Draw word-wrapped lines starting at y_top. Returns the y below the last line."""
    y = y_top
    for paragraph in text.split("\n"):
        lines = wrap_lines(paragraph, font, size, width) if paragraph.strip() else [""]
        for line in lines:
            y -= leading
            c.setFont(font, size)
            if align == "center":
                c.drawCentredString(x + width / 2, y, line)
            elif align == "right":
                c.drawRightString(x + width, y, line)
            else:
                c.drawString(x, y, line)
    return y


def draw_paragraph(c, text: str, style: ParagraphStyle, x: float, y_top: float, width: float) -> float:
    html = escape(text).replace("\n", "<br/>")
    para = Paragraph(html, style)
    _, height = para.wrap(width, 100000)
    para.drawOn(c, x, y_top - height)
    return y_top - height


def _style(font: str, size: float, leading: float, align: int = 0, color=INK) -> ParagraphStyle:
    return ParagraphStyle("p", fontName=font, fontSize=size, leading=leading, alignment=align, textColor=color, splitLongWords=True)


def wrap_lines(text: str, font: str, size: float, width: float) -> list[str]:
    """Word-wrap *text* to *width*. Unlike simpleSplit, a word longer than the line (a URL, an e-mail
    address, a name without spaces) is broken across lines instead of running off the page."""
    width = max(width, size)  # always room for at least one character
    out: list[str] = []
    for paragraph in text.replace("\r", "").split("\n"):
        words = paragraph.split()
        if not words:
            out.append("")
            continue
        line = ""
        for word in words:
            candidate = f"{line} {word}" if line else word
            if pdfmetrics.stringWidth(candidate, font, size) <= width:
                line = candidate
                continue
            if line:
                out.append(line)
            while pdfmetrics.stringWidth(word, font, size) > width:
                cut = 1
                while cut < len(word) and pdfmetrics.stringWidth(word[: cut + 1], font, size) <= width:
                    cut += 1
                out.append(word[:cut])
                word = word[cut:]
            line = word
        out.append(line)
    return out


def fit_lines(text: str, font: str, sizes: tuple[float, ...], width: float, max_lines: int) -> tuple[list[str], float]:
    """Wrap *text* into at most *max_lines* lines of *width*, trying each font size in turn (largest first).

    If even the smallest size needs more lines, the last kept line ends with an ellipsis. Returns (lines, size)."""
    text = " ".join(text.split())
    if not text:
        return [], sizes[0]
    for size in sizes:
        lines = wrap_lines(text, font, size, width)
        if len(lines) <= max_lines:
            return lines, size
    size = sizes[-1]
    lines = wrap_lines(text, font, size, width)[:max_lines]
    last = lines[-1].rstrip()
    while last and pdfmetrics.stringWidth(last + "…", font, size) > width:
        last = last[:-1].rstrip()
    lines[-1] = last + "…"
    return lines, size


def parse_committee(text: str) -> list[tuple[str, list[tuple[str, str]]]]:
    """Committee text as groups: "# Heading" starts a group, "Name | Role" (role optional) adds a member.

    The same rules as the Front matter editor (lib/front-matter-helpers.ts parseCommittee)."""
    groups: list[tuple[str, list[tuple[str, str]]]] = []
    for raw in text.replace("\r", "").split("\n"):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            groups.append((line.lstrip("#").strip(), []))
            continue
        if not groups:
            groups.append(("", []))
        name, _, role = line.partition("|")
        if name.strip():
            groups[-1][1].append((name.strip(), role.strip()))
    return [group for group in groups if group[0] or group[1]]


HEADER_SIZES = (8.0, 7.5, 7.0, 6.5)  # running header and footer text: shrunk in these steps before it wraps or is shortened

# Committee pages: sizes at scale 1, matching the Front matter editor's committee spread.
COMMITTEE_TITLE_SIZE = 22
COMMITTEE_NAME_SIZE = 11
COMMITTEE_ROLE_SIZE = 9.5
COMMITTEE_HEADING_SIZE = 8.5
COMMITTEE_COLUMN_GAP = 18
COMMITTEE_SCALES = (1.0, 0.93, 0.86, 0.8, 0.74, 0.68)  # tried in turn until a section fits on one page
COMMITTEE_FLOW_SCALE = 0.86  # a section too long for one page even at the smallest scale continues over more pages
ROLE_INK = HexColor("#444444")


@dataclass
class _CmCell:
    name: list[str]
    role: list[str]
    height: float


@dataclass
class _CmBlock:
    kind: str  # group | image
    lead: float = 0.0  # space above the block (none at the top of a page)
    heading: list[str] = field(default_factory=list)
    heading_space: float = 0.0  # character spacing of the heading (0 when it had to wrap)
    columns: list[list[_CmCell]] = field(default_factory=list)
    column_w: float = 0.0
    height: float = 0.0
    image_h: float = 0.0


@dataclass
class _CmPage:
    title: str
    scale: float
    blocks: list[_CmBlock] = field(default_factory=list)


def _split_columns(cells: list[_CmCell], cols: int) -> list[list[_CmCell]]:
    """Fill columns top to bottom, like the editor's CSS columns: the first ceil(n/cols) entries go left."""
    per = max(1, -(-len(cells) // cols))
    return [cells[i * per : (i + 1) * per] for i in range(cols) if cells[i * per : (i + 1) * per]]


def _columns_height(cells: list[_CmCell], cols: int) -> float:
    return max((sum(cell.height for cell in column) for column in _split_columns(cells, cols)), default=0.0)


# ------------------------------------------------------------------ vector icons (no font needed)


def icon(c, name: str, x: float, y: float, s: float) -> None:
    """A small line icon whose top-left corner is at (x, y)."""
    c.saveState()
    c.setStrokeColor(INK)
    c.setFillColor(INK)
    c.setLineWidth(max(0.6, s * 0.09))
    c.setLineCap(1)
    bottom = y - s
    if name == "person":
        c.circle(x + s / 2, y - s * 0.3, s * 0.2, stroke=1, fill=0)
        c.arc(x + s * 0.15, bottom - s * 0.35, x + s * 0.85, bottom + s * 0.5, 0, 180)
    elif name == "building":
        c.rect(x + s * 0.18, bottom, s * 0.64, s * 0.62, stroke=1, fill=0)
        p = c.beginPath()
        p.moveTo(x + s * 0.08, bottom + s * 0.62)
        p.lineTo(x + s * 0.5, y)
        p.lineTo(x + s * 0.92, bottom + s * 0.62)
        c.drawPath(p, stroke=1, fill=0)
        c.rect(x + s * 0.42, bottom, s * 0.16, s * 0.28, stroke=1, fill=0)
    elif name == "calendar":
        c.rect(x + s * 0.1, bottom + s * 0.05, s * 0.8, s * 0.75, stroke=1, fill=0)
        c.line(x + s * 0.1, bottom + s * 0.55, x + s * 0.9, bottom + s * 0.55)
        c.line(x + s * 0.33, y - s * 0.05, x + s * 0.33, y - s * 0.28)
        c.line(x + s * 0.67, y - s * 0.05, x + s * 0.67, y - s * 0.28)
    elif name == "pin":
        c.circle(x + s / 2, y - s * 0.38, s * 0.28, stroke=1, fill=0)
        p = c.beginPath()
        p.moveTo(x + s * 0.28, y - s * 0.58)
        p.lineTo(x + s / 2, bottom + s * 0.02)
        p.lineTo(x + s * 0.72, y - s * 0.58)
        c.drawPath(p, stroke=1, fill=0)
    else:  # book
        c.rect(x + s * 0.08, bottom + s * 0.1, s * 0.4, s * 0.75, stroke=1, fill=0)
        c.rect(x + s * 0.52, bottom + s * 0.1, s * 0.4, s * 0.75, stroke=1, fill=0)
    c.restoreState()


# ------------------------------------------------------------------ renderer


class _Renderer:
    def __init__(self, data: BookData, options: Options) -> None:
        self.data = data
        self.options = options
        self.t = {**TEMPLATE_DEFAULTS, **(data.template or {})}
        self.fm = data.front if options.include_front_matter else None
        self.regular, self.bold, self.italic, self.uni = fonts(str(self.t["paper_font_family"]))
        self.sans_regular, self.sans_bold, _, self.sans_uni = fonts("sans")
        self.buffer = io.BytesIO()
        self._logo_readers: dict[Path, ImageReader | None] = {}  # header logos repeat on every page: decode once per book
        self.c = None  # set in render()
        # Problems that did not stop the book but that the user must know about before printing.
        self.warnings: list[str] = []
        self._font_warning_given = False
        self._committee_layouts: dict[str, list[_CmPage]] = {}
        self.pages = build_pages(data, options, committee_pages=lambda section: len(self.committee_layout(section)))
        # Optional callback(done, total) called as pages are produced; it may raise to cancel.
        self.on_progress = None

    def report(self, done: int, total: int) -> None:
        if self.on_progress is not None:
            self.on_progress(done, total)

    # -- small utilities
    def s(self, text: str) -> str:
        result = safe(text, self.uni)
        if not self._font_warning_given:
            if result != (text or "").replace("\r", ""):
                self._warn_font("appear as '?' because no Unicode font is available on the server", text)
            elif self.uni:
                missing = sorted({ch for ch in (text or "") if ord(ch) > 0x7F and not ch.isspace() and not _has_glyph(self.regular, ch)})
                if missing:
                    self._warn_font("are not covered by the book font and print as empty boxes", "".join(missing[:8]))
        return result

    def _warn_font(self, problem: str, sample: str) -> None:
        self._font_warning_given = True
        shown = "".join(ch for ch in sample if ord(ch) > 0x7F)[:8]
        self.warnings.append(
            f"Some characters ({shown}) {problem}. The bundled DejaVu fonts cover Latin, Greek and Cyrillic "
            "text but not scripts such as Devanagari or Chinese. Check those titles and names before printing."
        )

    def ss(self, text: str) -> str:
        return safe(text, self.sans_uni)

    @property
    def side(self) -> float:
        return mm(self.t["page_side"])

    @property
    def inner_w(self) -> float:
        return PAGE_W - 2 * self.side

    def content_top(self) -> float:
        return PAGE_H - mm(self.t["page_top"])

    def content_bottom(self) -> float:
        return mm(self.t["page_bottom"])

    # -- header and footer shared by poster pages
    def header(self) -> float:
        """Draws the header and returns the y where content may start."""
        c, t = self.c, self.t
        top = self.content_top()
        if not t["header_on"]:
            return top
        slots = ("left", "center", "right")
        texts = {"left": t["header_conf"], "center": t["header_org"], "right": t["header_year"]}
        logo_h = mm(t["header_logo_size"])
        shown = {
            slot: self.data.logos.get(slot)
            for slot in slots
            if t["header_logos"] and t.get(f"header_{slot}_logo") and self.data.logos.get(slot)
        }
        # Logos that can be read; a slot whose logo cannot be read shows its text instead.
        logos: dict[str, tuple[ImageReader, float, float]] = {}
        for slot, path in shown.items():
            if path not in self._logo_readers:
                self._logo_readers[path] = _reader(path)
            reader = self._logo_readers[path]
            if reader:
                iw, ih = reader.getSize()
                scale = min(logo_h / ih, (self.inner_w / 3 - mm(3)) / iw)
                logos[slot] = (reader, iw * scale, ih * scale)
        labels = {slot: " ".join(self.ss(str(texts[slot] or "")).split()) for slot in slots if slot not in logos}
        labels = {slot: text for slot, text in labels.items() if text}
        used = [slot for slot in slots if slot in logos or slot in labels]
        natural = {
            slot: logos[slot][1] if slot in logos else pdfmetrics.stringWidth(labels[slot], self.sans_regular, HEADER_SIZES[0])
            for slot in used
        }
        # Every slot stays inside its own box, so a long conference name wraps instead of running into
        # the next slot or off the page. The centre takes what it needs (up to a third); the sides share the rest.
        gutter = mm(4)
        widths: dict[str, float] = {}
        if "center" in used:
            widths["center"] = min(natural["center"], self.inner_w / 3)
            for slot in ("left", "right"):
                widths[slot] = (self.inner_w - widths["center"]) / 2 - gutter
        elif "left" in used and "right" in used:
            half = (self.inner_w - gutter) / 2
            left, right = natural["left"], natural["right"]
            if left + right + gutter <= self.inner_w:
                widths = {"left": left, "right": right}
            elif left <= half:
                widths = {"left": left, "right": self.inner_w - gutter - left}
            elif right <= half:
                widths = {"left": self.inner_w - gutter - right, "right": right}
            else:
                widths = {"left": half, "right": half}
        else:
            widths = {slot: self.inner_w for slot in used}
        fitted = {slot: fit_lines(labels[slot], self.sans_regular, HEADER_SIZES, widths[slot], 2) for slot in labels if slot in widths}
        text_h = max((len(lines) * size * 1.2 for lines, size in fitted.values()), default=0.0)
        height = max(logo_h if logos else mm(5), text_h + mm(1))
        for slot in used:
            if slot in logos:
                reader, dw, dh = logos[slot]
                lx = self.side if slot == "left" else (PAGE_W - dw) / 2 if slot == "center" else PAGE_W - self.side - dw
                c.drawImage(reader, lx, top - (height + dh) / 2, dw, dh, mask="auto")
                continue
            lines, size = fitted[slot]
            leading = size * 1.2
            block_top = top - (height - len(lines) * leading) / 2
            c.setFont(self.sans_regular, size)
            c.setFillColor(INK)
            for index, line in enumerate(lines):
                y = block_top - leading * index - leading / 2 - size * 0.35
                if slot == "left":
                    c.drawString(self.side, y, line)
                elif slot == "center":
                    c.drawCentredString(PAGE_W / 2, y, line)
                else:
                    c.drawRightString(PAGE_W - self.side, y, line)
        y_after = top - height - mm(2)
        if t["header_rule"]:
            c.setStrokeColor(INK)
            c.setLineWidth(0.6)
            c.line(self.side, y_after, PAGE_W - self.side, y_after)
            y_after -= mm(4)
        return y_after

    def footer(self, label: str, side: str) -> float:
        """Draws the footer and returns the y of its top edge (content must stay above it)."""
        c, t = self.c, self.t
        y = mm(t["page_bottom"])
        if not t["footer_on"]:
            return y
        base = y - mm(4)
        if t["footer_rule"]:
            c.setStrokeColor(INK)
            c.setLineWidth(0.6)
            c.line(self.side, y, PAGE_W - self.side, y)
        c.setFont(self.sans_regular, 8)
        c.setFillColor(INK)
        # The footer text keeps clear of the page number: it wraps onto a second line, and only a text
        # too long even for that is shortened with an ellipsis.
        label_w = pdfmetrics.stringWidth(label, self.sans_regular, 8)
        room = self.inner_w / 2 - label_w / 2 - mm(4) if side == "center" else self.inner_w - label_w - mm(6)
        lines, size = fit_lines(self.ss(str(t["footer_text"] or "")), self.sans_regular, HEADER_SIZES, room, 2)
        if side == "left":
            c.drawString(self.side, base, label)
        elif side == "center":
            c.drawCentredString(PAGE_W / 2, base, label)
        else:
            c.drawRightString(PAGE_W - self.side, base, label)
        c.setFont(self.sans_regular, size)
        for index, line in enumerate(lines):
            if side == "left":
                c.drawRightString(PAGE_W - self.side, base - index * size * 1.2, line)
            else:
                c.drawString(self.side, base - index * size * 1.2, line)
        return y + mm(2)

    def folio(self, label: str) -> None:
        c = self.c
        c.setFont(self.sans_regular, 9)
        c.setFillColor(MUTED)
        c.drawCentredString(PAGE_W / 2, mm(12), label)
        c.setFillColor(INK)

    # -- individual pages
    def cover(self, back: bool) -> None:
        c, t, d = self.c, self.t, self.data
        c.setFillColor(INK)
        c.rect(0, 0, PAGE_W, PAGE_H, stroke=0, fill=1)
        image = None if back else d.cover_image
        if image and draw_image_cover(c, image, PAGE_W, PAGE_H, t["cover_image_x"], t["cover_image_y"], t["cover_image_zoom"]):
            c.saveState()
            c.setFillColor(Color(0, 0, 0, alpha=t["cover_overlay"] / 100))
            c.rect(0, 0, PAGE_W, PAGE_H, stroke=0, fill=1)
            c.restoreState()
        fm = self.fm or {}
        title = self.s((fm.get("cover", {}).get("title") or d.conference_title))
        year = self.s(str(fm.get("cover", {}).get("year") or d.conference_year))
        org = self.s((fm.get("cover", {}).get("org") or d.conference_org))
        align = t["cover_text_align"] if t["cover_text_align"] in ("left", "center") else "center"
        margin = mm(30)
        width = PAGE_W - 2 * margin
        c.setFillColor(white)
        blocks: list[tuple[str, str, float, float]] = []  # (text, font, size, gap before)
        if back:
            blocks.append((title, self.regular, t["cover_title_size"] * 0.7, 0))
            meta = d.meta or {}
            lines = [meta.get("publisher"), meta.get("venue"), meta.get("date"), f"ISBN {meta['isbn']}" if meta.get("isbn") else ""]
            for line in [self.s(str(x)) for x in lines if x] or [year]:
                blocks.append((line, self.regular, t["cover_text_size"], mm(6)))
        else:
            pre = self.s(fm.get("title", {}).get("pre", ""))
            if pre:
                blocks.append((pre.upper(), self.sans_regular, 9, 0))
            blocks.append((title, self.regular, t["cover_title_size"], mm(8)))
            blocks.append((year, self.regular, t["cover_text_size"], mm(8)))
            if org:
                blocks.append((org, self.regular, t["cover_text_size"], mm(4)))
        total = 0.0
        measured = []
        for text, font, size, gap in blocks:
            lines = []
            for part in text.split("\n"):
                lines += wrap_lines(part, font, size, width)
            height = len(lines) * size * 1.25
            measured.append((lines, font, size, gap, height))
            total += gap + height
        y = PAGE_H / 2 + total / 2
        for lines, font, size, gap, height in measured:
            y -= gap
            for line in lines:
                y -= size * 1.25
                c.setFont(font, size)
                if align == "center":
                    c.drawCentredString(PAGE_W / 2, y + size * 0.2, line)
                else:
                    c.drawString(margin, y + size * 0.2, line)
        c.setFillColor(INK)

    def title_page(self, page: Page) -> None:
        c, fm, d = self.c, self.fm or {}, self.data
        blocks = []
        pre = self.s(fm.get("title", {}).get("pre", ""))
        if pre:
            blocks.append((pre.upper(), self.sans_regular, 9, 0))
        blocks.append((self.s(fm.get("title", {}).get("title") or d.conference_title), self.regular, 26, mm(6)))
        for key in ("by", "org"):
            value = self.s(fm.get("title", {}).get(key, ""))
            if value:
                blocks.append((value, self.regular, 12, mm(6)))
        year = self.s(fm.get("title", {}).get("year", ""))
        if year:
            blocks.append((year, self.sans_regular, 9, mm(6)))
        width = self.inner_w
        measured, total = [], 0.0
        for text, font, size, gap in blocks:
            lines = []
            for part in text.split("\n"):
                lines += wrap_lines(part, font, size, width)
            height = len(lines) * size * 1.25
            measured.append((lines, font, size, gap))
            total += gap + height
        y = PAGE_H / 2 + total / 2
        c.setFillColor(INK)
        for lines, font, size, gap in measured:
            y -= gap
            for line in lines:
                y -= size * 1.25
                c.setFont(font, size)
                c.drawCentredString(PAGE_W / 2, y + size * 0.2, line)
        self.folio(page.label)

    # -- committee pages
    def _committee_image(self) -> tuple[Path, int, int] | None:
        fm = self.fm or {}
        path = self.data.committee_image
        if not fm.get("committee_image_enabled") or path is None:
            return None
        size = _checked_size(path)
        if size is None:
            self.warnings.append("The committee photo could not be read, so it is left out of the committee page. Upload it again.")
            return None
        return path, size[0], size[1]

    def committee_layout(self, section: str) -> list[_CmPage]:
        """The pages of one committee section ("org" or "tpc"), laid out once and reused when drawing.

        The section is set as large as possible on one page (the editor's sizes, then smaller steps). A list
        too long even at the smallest step continues on further pages at a comfortable size, so no name is
        ever cut off or dropped."""
        if section in self._committee_layouts:
            return self._committee_layouts[section]
        fm = self.fm or {}
        groups = parse_committee(self.s(str((fm.get(section) or {}).get("text") or "")))
        title = "Organizing Committee" if section == "org" else "Technical Programme Committee"
        sections = committee_sections(fm)
        # The optional photo follows the last committee list, as in the editor.
        image = self._committee_image() if sections and section == sections[-1] else None
        space = self.content_top() - (COMMITTEE_TITLE_SIZE + 2 + 16) - self.content_bottom()
        chosen: tuple[float, list[list[_CmBlock]]] | None = None
        for scale in COMMITTEE_SCALES:
            pages = self._committee_paginate(groups, scale, space, image)
            if len(pages) == 1:
                chosen = (scale, pages)
                break
        if chosen is None:
            chosen = (COMMITTEE_FLOW_SCALE, self._committee_paginate(groups, COMMITTEE_FLOW_SCALE, space, image))
        scale, pages = chosen
        layout = [_CmPage(title if index == 0 else f"{title} (continued)", scale, blocks) for index, blocks in enumerate(pages)]
        self._committee_layouts[section] = layout
        return layout

    def _committee_cell(self, name: str, role: str, scale: float, width: float) -> _CmCell:
        name_size, role_size = COMMITTEE_NAME_SIZE * scale, COMMITTEE_ROLE_SIZE * scale
        names = wrap_lines(name, self.bold, name_size, width)
        roles = wrap_lines(role, self.regular, role_size, width) if role else []
        height = len(names) * name_size * 1.28 + len(roles) * role_size * 1.3 + 8 * scale
        return _CmCell(names, roles, height)

    def _committee_heading(self, text: str, scale: float) -> tuple[list[str], float, float]:
        """(lines, character spacing, height) of a group heading set in spaced capitals above a rule."""
        size = COMMITTEE_HEADING_SIZE * scale
        upper = text.upper()
        spacing = 1.2 * scale
        if pdfmetrics.stringWidth(upper, self.sans_bold, size) + spacing * len(upper) <= self.inner_w:
            lines = [upper]
        else:
            lines, spacing = wrap_lines(upper, self.sans_bold, size, self.inner_w), 0.0
        return lines, spacing, 0.7 + 9 * scale + len(lines) * size * 1.25 + 6 * scale

    def _committee_paginate(self, groups, scale: float, space: float, image) -> list[list[_CmBlock]]:
        pages: list[list[_CmBlock]] = [[]]
        used = 0.0
        for heading, people in groups:
            roles = any(role for _, role in people)
            cols = 1 if len(people) <= 1 else 3 if (not roles and len(people) > 20) else 2
            column_w = (self.inner_w - COMMITTEE_COLUMN_GAP * (cols - 1)) / cols
            cells = [self._committee_cell(name, role, scale, column_w) for name, role in people]
            start, first = 0, True
            while True:
                lead = 16 * scale if pages[-1] else 0.0
                head_lines, head_space, head_h = self._committee_heading(heading if first else f"{heading} (continued)", scale) if heading else ([], 0.0, 0.0)
                rest = cells[start:]
                count = len(rest)
                while count > 0 and lead + head_h + _columns_height(rest[:count], cols) > space - used:
                    count -= 1
                if rest and count == 0 or not rest and lead + head_h > space - used:
                    if pages[-1]:  # start the group (or what is left of it) on a fresh page
                        pages.append([])
                        used = 0.0
                        continue
                    count = min(1, len(rest))  # one entry taller than a whole page: placed anyway
                chunk = rest[:count]
                block = _CmBlock(
                    "group", lead=lead, heading=head_lines, heading_space=head_space,
                    columns=_split_columns(chunk, cols) if chunk else [], column_w=column_w,
                    height=lead + head_h + _columns_height(chunk, cols),
                )
                pages[-1].append(block)
                used += block.height
                start += count
                first = False
                if start >= len(cells):
                    break
                pages.append([])
                used = 0.0
        if image:
            _, iw, ih = image
            wanted = min(self.inner_w * ih / iw, space * 0.45)
            lead = 16 * scale if pages[-1] else 0.0
            room = space - used - lead
            if room >= min(wanted, mm(45)):
                height = min(wanted, room)
            else:
                pages.append([])
                lead, height = 0.0, wanted
            pages[-1].append(_CmBlock("image", lead=lead, height=lead + height, image_h=height))
        return pages

    def committee(self, page: Page) -> None:
        c = self.c
        layout = self.committee_layout(page.text or "org")
        sheet = layout[min(max(page.part, 1), len(layout)) - 1]
        s = sheet.scale
        x, w = self.side, self.inner_w
        y = self.content_top() - COMMITTEE_TITLE_SIZE - 2
        c.setFillColor(INK)
        title, title_size = fit_lines(sheet.title, self.regular, tuple(range(COMMITTEE_TITLE_SIZE, 13, -1)), w, 1)
        c.setFont(self.regular, title_size)
        c.drawString(x, y, title[0] if title else "")
        y -= 16
        for block in sheet.blocks:
            y -= block.lead
            if block.kind == "image":
                image = self._committee_image_path()
                if image:
                    draw_image_fit(c, image, x, y - block.image_h, w, block.image_h)
                y -= block.image_h
                continue
            if block.heading:
                c.setStrokeColor(INK)
                c.setLineWidth(0.7)
                c.line(x, y, x + w, y)
                y -= 0.7 + 9 * s
                size = COMMITTEE_HEADING_SIZE * s
                c.setFont(self.sans_bold, size)
                for line in block.heading:
                    y -= size * 1.25
                    c.drawString(x, y + size * 0.25, line, charSpace=block.heading_space)
                y -= 6 * s
            name_size, role_size = COMMITTEE_NAME_SIZE * s, COMMITTEE_ROLE_SIZE * s
            for index, column in enumerate(block.columns):
                cx = x + index * (block.column_w + COMMITTEE_COLUMN_GAP)
                cy = y
                for cell in column:
                    c.setFillColor(INK)
                    c.setFont(self.bold, name_size)
                    for line in cell.name:
                        cy -= name_size * 1.28
                        c.drawString(cx, cy + name_size * 0.28, line)
                    c.setFillColor(ROLE_INK)
                    c.setFont(self.regular, role_size)
                    for line in cell.role:
                        cy -= role_size * 1.3
                        c.drawString(cx, cy + role_size * 0.3, line)
                    cy -= 8 * s
            y -= max((sum(cell.height for cell in column) for column in block.columns), default=0.0)
            c.setFillColor(INK)
        self.folio(page.label)

    def _committee_image_path(self) -> Path | None:
        return self.data.committee_image

    def preface(self, page: Page) -> None:
        c = self.c
        y = self.content_top()
        title = "Preface" + (f" ({page.part} of {page.parts})" if page.parts > 1 else "")
        c.setFont(self.regular, 20)
        c.setFillColor(INK)
        y -= 22
        c.drawString(self.side, y, self.s(title))
        y -= mm(5)
        style = _style(self.regular, 10.5, 10.5 * 1.5, align=4)
        for paragraph in page.text.split("\n\n"):
            if y < self.content_bottom() + mm(10):
                break
            y = draw_paragraph(c, self.s(paragraph), style, self.side, y, self.inner_w) - 6
        self.folio(page.label)

    def contents(self, page: Page) -> None:
        c, t, fm = self.c, self.t, self.fm or {}
        y = self.content_top()
        c.setFont(self.regular, 22)
        c.setFillColor(INK)
        y -= 24
        c.drawString(self.side, y, self.s(fm.get("toc", {}).get("heading") or "Contents"))
        y -= mm(6)
        size = float(t["toc_size"])
        right = PAGE_W - self.side
        numbers = bool(t["toc_numbers"])
        for title, label in page.items:
            lines = wrap_lines(self.s(title), self.regular, size, self.inner_w - (mm(14) if numbers else 0))
            if y - len(lines) * size * 1.3 < self.content_bottom():
                break
            for index, line in enumerate(lines):
                y -= size * 1.3
                c.setFont(self.regular, size)
                c.drawString(self.side, y, line)
                if index == len(lines) - 1 and numbers:
                    c.setFont(self.regular, size)
                    c.drawRightString(right, y, label)
                    if t["toc_leaders"]:
                        start = self.side + pdfmetrics.stringWidth(line, self.regular, size) + 4
                        end = right - pdfmetrics.stringWidth(label, self.regular, size) - 4
                        if end > start:
                            c.saveState()
                            c.setDash(0.5, 2.5)
                            c.setStrokeColor(MUTED)
                            c.line(start, y + 1.5, end, y + 1.5)
                            c.restoreState()
            y -= size * 0.5
        self.folio(page.label)

    def poster_image_page(self, page: Page) -> None:
        c = self.c
        y_top = self.header()
        y_bottom = self.footer(page.label, "left" if self.t["footer_position"] == "outer" else self.t["footer_position"])
        if not draw_image_fit(c, page.poster.image_path if page.poster else None, self.side, y_bottom + mm(2), self.inner_w, y_top - y_bottom - mm(2)):
            c.setFont(self.sans_regular, 10)
            c.setFillColor(MUTED)
            c.drawCentredString(PAGE_W / 2, (y_top + y_bottom) / 2, "Poster image unavailable")
            name = (page.poster.title or "Untitled poster") if page.poster else "A poster"
            self.warnings.append(
                f"“{name}”: the poster image could not be read, so its page says “Poster image unavailable”. "
                "Replace the image and generate the book again."
            )
            c.setFillColor(INK)

    def info_page(self, page: Page) -> None:
        """The details page beside each poster. Everything is measured first and set smaller when needed,
        so a long title, author list or abstract never runs into the footer or off the page."""
        t, poster = self.t, page.poster
        assert poster is not None
        top = self.header()
        bottom = self.footer(page.label, "right" if t["footer_position"] == "outer" else t["footer_position"]) + mm(2)
        start = float(t["paper_body_size"]) * 1.4
        abstract = self.s(poster.abstract.strip())
        base = start
        while self._info_body(poster, page, top, base, abstract, draw=False) < bottom and base > start * 0.62:
            base *= 0.94
        if self._info_body(poster, page, top, base, abstract, draw=False) < bottom and abstract:
            # Still too long at the smallest size: shorten the abstract (the poster itself is unchanged).
            low, high = 0, len(abstract)
            while low < high:
                middle = (low + high + 1) // 2
                if self._info_body(poster, page, top, base, abstract[:middle].rstrip() + "…", draw=False) >= bottom:
                    low = middle
                else:
                    high = middle - 1
            abstract = abstract[:low].rstrip() + "…"
            self.warnings.append(
                f"“{poster.title or 'Untitled poster'}”: the abstract is too long for its details page, so the printed "
                "abstract is shortened. Shorten it in the poster's details to print it in full."
            )
        self._info_body(poster, page, top, base, abstract, draw=True)

    def _info_body(self, poster: PosterRow, page: Page, y: float, base: float, abstract: str, draw: bool) -> float:
        """Lays out (and, when *draw* is set, draws) the details page body at body size *base*. Returns the y below it."""
        c, t, d = self.c, self.t, self.data
        leading = base * float(t["paper_line_spacing"])
        x, w = self.side, self.inner_w

        def paragraph(text: str, style: ParagraphStyle, px: float, y_top: float, width: float) -> float:
            if draw:
                return draw_paragraph(c, text, style, px, y_top, width)
            _, height = Paragraph(escape(text).replace("\n", "<br/>"), style).wrap(width, 100000)
            return y_top - height

        label = self.ss(f"Poster {poster.number if poster.number is not None else page.pos}")
        chip_w = pdfmetrics.stringWidth(label, self.sans_regular, base * 0.8) + base * 1.2
        chip_h = base * 1.2
        if draw:
            c.setFillColor(CHIP_BG)
            c.roundRect(x, y - chip_h, chip_w, chip_h, chip_h / 2, stroke=0, fill=1)
            c.setFillColor(CHIP_FG)
            c.setFont(self.sans_regular, base * 0.8)
            c.drawString(x + base * 0.6, y - chip_h + base * 0.35, label)
            c.setFillColor(INK)
        y -= chip_h + base * 0.7

        title_size = base * 1.7
        y = paragraph(self.s(poster.title), _style(self.bold, title_size, title_size * 1.18), x, y, w) - base * 0.7

        icon_w = base * 1.7

        def row(name: str, text: str, y_top: float) -> float:
            if draw:
                icon(c, name, x, y_top - leading * 0.15, base)
            return paragraph(text, _style(self.regular, base, leading), x + icon_w, y_top, w - icon_w) - base * 0.3

        authors = [a.strip() for a in poster.authors.split(";") if a.strip()]
        if authors:
            y = row("person", self.s("\n".join(authors)), y)
        if poster.department.strip():
            y = row("building", self.s(poster.department.strip()), y)

        def section(title: str, y_top: float) -> float:
            y_top -= base * 0.8
            if draw:
                c.setStrokeColor(RULE)
                c.setLineWidth(0.8)
                c.line(x, y_top, x + w, y_top)
            y_top -= base * 1.3
            if draw:
                c.setFillColor(INK)
                c.setFont(self.sans_bold, base)
                c.drawString(x, y_top, title)
            return y_top - base * 0.5

        if abstract:
            y = section("Abstract", y)
            y = paragraph(abstract, _style(self.regular, base, leading), x, y, w) - base * 0.2
        y = section("Conference details", y)
        name = d.conference_title if str(d.conference_year) in d.conference_title else f"{d.conference_title} {d.conference_year}"
        y = row("book", self.s(name), y)
        meta = d.meta or {}
        if str(meta.get("venue", "")).strip():
            y = row("pin", self.s(str(meta["venue"]).strip()), y)
        if str(meta.get("date", "")).strip():
            y = row("calendar", self.s(str(meta["date"]).strip()), y)
        return y

    # -- driver
    def render(self) -> tuple[bytes, int]:
        from reportlab.pdfgen import canvas

        d = self.data
        self.c = c = canvas.Canvas(self.buffer, pagesize=A4, pageCompression=1)
        c.setTitle(self.s(d.conference_title))
        c.setAuthor(self.s(d.conference_org or d.conference_title))
        c.setSubject(f"Poster Book, {d.conference_year}")
        c.setCreator("ConferenceBookManager")
        outline = {"cover": "Front cover", "title": "Title page", "committee": "Committee", "preface": "Preface", "contents": "Contents", "back": "Back cover"}
        seen: set[str] = set()
        for index, page in enumerate(self.pages):
            key = f"p{index}"
            c.bookmarkPage(key)
            if page.kind == "poster" and page.poster:
                if "posters" not in seen:  # parent entry so the poster titles nest under it
                    seen.add("posters")
                    c.bookmarkPage("posters-start")
                    c.addOutlineEntry("Posters", "posters-start", level=0)
                c.addOutlineEntry(self.s(page.poster.title)[:120], key, level=1)
            elif page.kind in outline and page.kind not in seen:
                seen.add(page.kind)
                c.addOutlineEntry(outline[page.kind], key, level=0)
            c.setFillColor(INK)
            c.setStrokeColor(INK)
            if page.kind == "cover":
                self.cover(False)
            elif page.kind == "back":
                self.cover(True)
            elif page.kind == "title":
                self.title_page(page)
            elif page.kind == "committee":
                self.committee(page)
            elif page.kind == "preface":
                self.preface(page)
            elif page.kind == "contents":
                self.contents(page)
            elif page.kind == "poster":
                self.poster_image_page(page)
            elif page.kind == "info":
                self.info_page(page)
            c.showPage()
            self.report(index + 1, len(self.pages))
        c.save()
        return self.buffer.getvalue(), len(self.pages)


def render_poster_book(data: BookData, options: Options | None = None) -> tuple[bytes, int]:
    """Return (pdf_bytes, page_count)."""
    return _Renderer(data, options or Options()).render()


def render_poster_book_with_warnings(data: BookData, options: Options | None = None, progress=None) -> tuple[bytes, int, list[str]]:
    """Return (pdf_bytes, page_count, warnings): same PDF as render_poster_book, plus problems to show the user.

    *progress*, if given, is called as progress(done_pages, total_pages); raising from it stops rendering.
    """
    renderer = _Renderer(data, options or Options())
    renderer.on_progress = progress
    pdf, count = renderer.render()
    return pdf, count, renderer.warnings
