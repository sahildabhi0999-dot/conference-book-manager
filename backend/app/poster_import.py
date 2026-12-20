"""Pure validation of a poster CSV plus the uploaded image filenames.

Touches no database and no filesystem. CSV specification (from the original project brief):

    title, authors, filename, page, abstract, department

* UTF-8 (BOM tolerated), comma separated, first row is the header (case-insensitive names).
* ``title``, ``authors`` and ``filename`` columns must exist and be filled on every row.
  ``page``, ``abstract`` and ``department`` are recognised optional columns (may be absent or
  empty); ``page`` must be a positive whole number when given. No other columns are required.
* ``filename`` must EXACTLY match an uploaded image name (case-sensitive, bare name, no fuzzy match).
* A filename referenced by more than one row is ambiguous: every row involved is rejected.
* Fully identical rows are reported as duplicate rows.
"""

import csv
import io
from dataclasses import dataclass, field

REQUIRED_COLUMNS = ("title", "authors", "filename")
OPTIONAL_COLUMNS = ("page", "abstract", "department")
ALL_COLUMNS = REQUIRED_COLUMNS + OPTIONAL_COLUMNS
ALLOWED_IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg")
MAX_CSV_BYTES = 2 * 1024 * 1024
MAX_ROWS = 2000
MAX_FIELD_LENGTH = 5000
MAX_IMAGE_FILENAME_LENGTH = 255
MAX_PAGE = 100000


@dataclass
class ImportIssue:
    code: str
    message: str
    row: int | None = None  # 1-based spreadsheet row number (header is row 1)
    field: str | None = None

    def as_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "row": self.row, "field": self.field}


@dataclass
class PosterRow:
    row: int
    title: str
    authors: str
    filename: str
    page: int | None = None
    abstract: str = ""
    department: str = ""


@dataclass
class PosterImportReport:
    valid_rows: list[PosterRow] = field(default_factory=list)
    errors: list[ImportIssue] = field(default_factory=list)
    warnings: list[ImportIssue] = field(default_factory=list)
    rows_total: int = 0
    rows_rejected: int = 0
    rows_skipped_blank: int = 0
    unreferenced_images: list[str] = field(default_factory=list)
    fatal: bool = False

    @property
    def can_import(self) -> bool:
        """All-or-nothing: no fatal problem, no rejected row, and at least one valid row."""
        return not self.fatal and self.rows_rejected == 0 and bool(self.valid_rows)

    def summary(self) -> dict[str, int | bool]:
        return {
            "rows_total": self.rows_total,
            "rows_accepted": len(self.valid_rows),
            "rows_rejected": self.rows_rejected,
            "rows_skipped": self.rows_skipped_blank,
            "errors": len(self.errors),
            "warnings": len(self.warnings),
            "unreferenced_images": len(self.unreferenced_images),
            "can_import": self.can_import,
        }

    def as_dict(self) -> dict:
        return {
            "summary": self.summary(),
            "errors": [issue.as_dict() for issue in self.errors],
            "warnings": [issue.as_dict() for issue in self.warnings],
            "unreferenced_images": self.unreferenced_images,
        }


def bad_filename(name: str) -> str | None:
    if not name:
        return "Image filename is empty"
    if len(name) > MAX_IMAGE_FILENAME_LENGTH:
        return "Image filename is too long"
    if "/" in name or "\\" in name or name in (".", "..") or "\x00" in name:
        return "Image filename must be a bare file name without folders"
    if name != name.strip():
        return "Image filename has leading or trailing spaces"
    if not name.lower().endswith(ALLOWED_IMAGE_EXTENSIONS):
        return "Image filename must end with " + ", ".join(ALLOWED_IMAGE_EXTENSIONS)
    return None


def _fatal(report: PosterImportReport, code: str, message: str) -> PosterImportReport:
    report.fatal = True
    report.errors.append(ImportIssue(code, message))
    return report


def validate_poster_import(csv_bytes: bytes, image_filenames: list[str]) -> PosterImportReport:
    report = PosterImportReport()
    if len(csv_bytes) > MAX_CSV_BYTES:
        return _fatal(report, "file_too_large", f"CSV exceeds {MAX_CSV_BYTES} bytes")
    try:
        text = csv_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        return _fatal(report, "bad_encoding", "CSV must be UTF-8 encoded")

    uploaded: set[str] = set()
    for name in image_filenames:
        if name in uploaded:
            _fatal(report, "duplicate_upload", f"Image '{name}' was uploaded more than once")
        uploaded.add(name)

    rows: list[tuple[int, list[str]]] = []
    try:
        reader = csv.reader(io.StringIO(text, newline=""))
        header = next(reader, None)
        if header is None or not any(cell.strip() for cell in header):
            return _fatal(report, "empty_file", "CSV has no header row")
        columns = [cell.strip().lower() for cell in header]
        missing = [name for name in REQUIRED_COLUMNS if name not in columns]
        if missing:
            return _fatal(report, "missing_columns", "Missing required column(s): " + ", ".join(missing))
        repeated = sorted({name for name in columns if name and columns.count(name) > 1})
        if repeated:
            return _fatal(report, "duplicate_columns", "Duplicate column(s): " + ", ".join(repeated))
        unknown = [c for c in columns if c and c not in ALL_COLUMNS]
        if unknown:
            report.warnings.append(
                ImportIssue("unknown_columns", "Ignored unknown column(s): " + ", ".join(unknown))
            )
        index = {name: columns.index(name) for name in columns if name}
        for row_number, cells in enumerate(reader, start=2):
            if not any(cell.strip() for cell in cells):
                report.rows_skipped_blank += 1
                continue
            if len(rows) >= MAX_ROWS:
                return _fatal(report, "too_many_rows", f"CSV has more than {MAX_ROWS} rows")
            rows.append((row_number, cells))
    except csv.Error as exc:
        return _fatal(report, "malformed_csv", f"CSV could not be parsed: {exc}")

    report.rows_total = len(rows)

    def cell(cells: list[str], name: str) -> str:
        position = index.get(name)
        return cells[position].strip() if position is not None and position < len(cells) else ""

    def raw_filename(cells: list[str]) -> str:
        position = index["filename"]
        return cells[position] if position < len(cells) else ""

    # Pre-pass: duplicate full rows and filenames referenced more than once (ambiguous).
    first_seen: dict[tuple, int] = {}
    duplicate_rows: dict[int, int] = {}
    references: dict[str, list[int]] = {}
    for row_number, cells in rows:
        signature = tuple(cell(cells, name) for name in ALL_COLUMNS)
        if signature in first_seen:
            duplicate_rows[row_number] = first_seen[signature]
        else:
            first_seen[signature] = row_number
        name = raw_filename(cells)
        if name.strip():
            references.setdefault(name, []).append(row_number)
    ambiguous = {name: numbers for name, numbers in references.items() if len(numbers) > 1}

    referenced: set[str] = set()
    seen_pages: dict[int, int] = {}
    for row_number, cells in rows:
        problems: list[ImportIssue] = []
        if len(cells) > len(columns):
            problems.append(ImportIssue("extra_cells", "Row has more cells than the header", row_number))
        for name in REQUIRED_COLUMNS:
            if not cell(cells, name):
                problems.append(ImportIssue("missing_value", f"'{name}' is required", row_number, name))
        for name in ALL_COLUMNS:
            if len(cell(cells, name)) > MAX_FIELD_LENGTH:
                problems.append(ImportIssue("value_too_long", f"'{name}' is too long", row_number, name))
        if row_number in duplicate_rows:
            problems.append(
                ImportIssue("duplicate_row", f"Identical to row {duplicate_rows[row_number]}", row_number)
            )

        page: int | None = None
        page_text = cell(cells, "page")
        if page_text:
            if page_text.isascii() and page_text.isdigit() and 1 <= int(page_text) <= MAX_PAGE:
                page = int(page_text)
            else:
                problems.append(
                    ImportIssue("bad_page", f"'page' must be a whole number from 1 to {MAX_PAGE}", row_number, "page")
                )

        image = raw_filename(cells)
        if image.strip():
            reason = bad_filename(image)
            if reason:
                problems.append(ImportIssue("bad_filename", reason, row_number, "filename"))
            else:
                if image in ambiguous:
                    others = [n for n in ambiguous[image] if n != row_number]
                    problems.append(
                        ImportIssue(
                            "duplicate_image_reference",
                            f"Image '{image}' is also referenced by row(s) {', '.join(map(str, others))}; "
                            "each image may belong to one poster",
                            row_number,
                            "filename",
                        )
                    )
                if image not in uploaded:
                    near = sorted(n for n in uploaded if n.casefold() == image.casefold())
                    hint = f" (an uploaded file differs only by case: '{near[0]}')" if near else ""
                    problems.append(
                        ImportIssue(
                            "image_not_uploaded",
                            f"No uploaded image named exactly '{image}'{hint}",
                            row_number,
                            "filename",
                        )
                    )
                else:
                    referenced.add(image)

        if problems:
            report.errors.extend(problems)
            report.rows_rejected += 1
            continue
        report.valid_rows.append(
            PosterRow(
                row=row_number,
                title=cell(cells, "title"),
                authors=cell(cells, "authors"),
                filename=image,
                page=page,
                abstract=cell(cells, "abstract"),
                department=cell(cells, "department"),
            )
        )
        if page is not None:
            if page in seen_pages:
                report.warnings.append(
                    ImportIssue("duplicate_page", f"Page {page} is also used on row {seen_pages[page]}", row_number, "page")
                )
            else:
                seen_pages[page] = row_number
        for name in ("title", "authors", "abstract", "department"):
            if cell(cells, name)[:1] in ("=", "+", "-", "@"):
                report.warnings.append(
                    ImportIssue(
                        "formula_like_value",
                        f"'{name}' starts with a spreadsheet formula character; escape it on export",
                        row_number,
                        name,
                    )
                )

    report.unreferenced_images = sorted(uploaded - referenced)
    for name in report.unreferenced_images:
        report.warnings.append(
            ImportIssue("unreferenced_image", f"Uploaded image '{name}' is not used by any CSV row")
        )
    return report
