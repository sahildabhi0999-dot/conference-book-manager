"""Poster CSV validation: exact filename matching, duplicates and accurate summaries.

CSV specification: title, authors, filename, page, abstract, department.
"""

from app.poster_import import MAX_ROWS, validate_poster_import

HEADER = "title,authors,filename,page,abstract,department\n"


def _csv(*rows: str, header: str = HEADER) -> bytes:
    return (header + "".join(row + "\n" for row in rows)).encode()


def codes(report):
    return [issue.code for issue in report.errors]


def test_valid_import_summary_is_accurate() -> None:
    report = validate_poster_import(
        _csv("One,A. Author,p1.png,1,Abs,Physics", "Two,B. Author,p2.jpg,2,,Chem"),
        ["p1.png", "p2.jpg"],
    )

    assert report.summary() == {
        "rows_total": 2,
        "rows_accepted": 2,
        "rows_rejected": 0,
        "rows_skipped": 0,
        "errors": 0,
        "warnings": 0,
        "unreferenced_images": 0,
        "can_import": True,
    }
    first = report.valid_rows[0]
    assert (first.title, first.authors, first.filename, first.page, first.abstract, first.department) == (
        "One", "A. Author", "p1.png", 1, "Abs", "Physics",
    )


def test_only_title_authors_filename_columns_are_required() -> None:
    report = validate_poster_import(b"title,authors,filename\nT,A,a.png\n", ["a.png"])

    assert report.can_import
    assert report.valid_rows[0].page is None and report.valid_rows[0].department == ""


def test_filename_match_is_exact_and_case_sensitive() -> None:
    report = validate_poster_import(_csv("T,A,P1.PNG,,,"), ["p1.png"])

    assert codes(report) == ["image_not_uploaded"]
    assert "differs only by case" in report.errors[0].message
    assert report.rows_rejected == 1 and not report.can_import


def test_no_fuzzy_fallback_for_missing_images() -> None:
    report = validate_poster_import(_csv("T,A,poster1.png,,,"), ["poster1.jpg", "poster-1.png"])

    assert codes(report) == ["image_not_uploaded"]
    assert sorted(report.unreferenced_images) == ["poster-1.png", "poster1.jpg"]


def test_rejects_paths_and_disallowed_extensions() -> None:
    report = validate_poster_import(
        _csv("T,A,../p1.png,,,", "T2,A,dir/p2.png,,,", "T3,A,p3.exe,,,", "T4,A, p4.png,,,"), []
    )

    assert codes(report) == ["bad_filename"] * 4
    assert report.rows_rejected == 4


def test_duplicate_image_reference_rejects_every_row_involved() -> None:
    report = validate_poster_import(
        _csv("T1,A,a.png,,,", "T2,A,b.png,,,", "T3,A,a.png,,,"), ["a.png", "b.png"]
    )

    assert codes(report) == ["duplicate_image_reference"] * 2
    assert [issue.row for issue in report.errors] == [2, 4]
    assert [row.filename for row in report.valid_rows] == ["b.png"]
    assert report.rows_rejected == 2 and not report.can_import


def test_identical_rows_are_duplicates() -> None:
    report = validate_poster_import(_csv("T,A,a.png,1,,", "T,A,b.png,1,,", "T,A,a.png,1,,"), ["a.png", "b.png"])

    assert "duplicate_row" in codes(report)


def test_duplicate_uploaded_filenames_are_fatal() -> None:
    report = validate_poster_import(_csv("T,A,a.png,,,"), ["a.png", "a.png"])

    assert report.fatal and "duplicate_upload" in codes(report)
    assert not report.can_import


def test_unreferenced_uploads_are_warnings_not_errors() -> None:
    report = validate_poster_import(_csv("T,A,a.png,,,"), ["a.png", "extra.png"])

    assert report.unreferenced_images == ["extra.png"]
    assert [w.code for w in report.warnings] == ["unreferenced_image"]
    assert report.can_import


def test_missing_values_columns_and_bad_page() -> None:
    row_problem = validate_poster_import(_csv(",A,a.png,,,"), ["a.png"])
    column_problem = validate_poster_import(b"title,authors\nT,A\n", [])
    page_problem = validate_poster_import(_csv("T,A,a.png,abc,,", "T2,A,b.png,0,,"), ["a.png", "b.png"])

    assert codes(row_problem) == ["missing_value"]
    assert row_problem.errors[0].field == "title" and row_problem.errors[0].row == 2
    assert column_problem.fatal and codes(column_problem) == ["missing_columns"]
    assert codes(page_problem) == ["bad_page", "bad_page"]


def test_any_rejected_row_blocks_the_whole_import() -> None:
    report = validate_poster_import(_csv("T,A,a.png,,,", "T2,A,missing.png,,,"), ["a.png"])

    assert report.summary()["rows_accepted"] == 1 and report.summary()["rows_rejected"] == 1
    assert report.can_import is False


def test_header_is_case_insensitive_and_bom_is_tolerated() -> None:
    data = b"\xef\xbb\xbfTitle,AUTHORS,Filename\nT,A,a.png\n"

    report = validate_poster_import(data, ["a.png"])

    assert report.can_import and report.rows_total == 1


def test_non_utf8_empty_and_oversized_files_are_fatal() -> None:
    assert codes(validate_poster_import(b"\xff\xfe\x00bad", [])) == ["bad_encoding"]
    assert codes(validate_poster_import(b"", [])) == ["empty_file"]
    assert codes(validate_poster_import(b"x" * (2 * 1024 * 1024 + 1), [])) == ["file_too_large"]


def test_row_limit_and_blank_lines_are_counted_as_skipped() -> None:
    many = "".join(f"T{i},A,{i}.png,,,\n" for i in range(MAX_ROWS + 1))
    assert codes(validate_poster_import((HEADER + many).encode(), [])) == ["too_many_rows"]

    report = validate_poster_import(_csv("", "T,A,a.png,,,", ",,,,,"), ["a.png"])
    assert report.rows_total == 1 and report.rows_skipped_blank == 2 and report.can_import


def test_formula_like_values_and_unknown_columns_warn() -> None:
    report = validate_poster_import(
        b"title,authors,filename,extra\n\"=cmd|' /C calc'!A0\",A,a.png,x\n", ["a.png"]
    )

    assert report.can_import
    assert sorted(w.code for w in report.warnings) == ["formula_like_value", "unknown_columns"]
