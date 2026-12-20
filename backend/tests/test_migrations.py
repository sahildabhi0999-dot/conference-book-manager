"""Alembic migration tests.

These run the real migration script against a throwaway SQLite file rather than only
inspecting ``Base.metadata``, so a migration that has drifted away from the models fails
the build. SQLite is used because the test suite must run without a PostgreSQL server;
PostgreSQL is what Docker Compose provisions for development.
"""

from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, UniqueConstraint, create_engine, inspect, text

from app.config import get_settings
from app.database import Base

BACKEND_ROOT = Path(__file__).resolve().parents[1]
ALEMBIC_INI = BACKEND_ROOT / "alembic.ini"
ALEMBIC_SCRIPTS = BACKEND_ROOT / "alembic"

EXPECTED_TABLES = {
    "universities",
    "users",
    "memberships",
    "conferences",
    "books",
    "documents",
    "document_versions",
    "audit_events",
    "university_registration_requests",
    "password_reset_tokens",
    "revoked_tokens",
    "generated_books",
}


def _alembic_config() -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_SCRIPTS))
    return config


@pytest.fixture()
def migrated_engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Engine]:
    """Apply ``alembic upgrade head`` to an empty database file and yield its engine."""
    database_path = tmp_path / "migration_check.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"

    monkeypatch.setenv("DATABASE_URL", database_url)
    # Settings are cached; the migration must observe the temporary database URL.
    get_settings.cache_clear()

    command.upgrade(_alembic_config(), "head")

    engine = create_engine(database_url)
    try:
        yield engine
    finally:
        engine.dispose()
        get_settings.cache_clear()


def _unique_column_sets_from_database(engine: Engine, table_name: str) -> set[frozenset[str]]:
    inspector = inspect(engine)
    column_sets: set[frozenset[str]] = set()
    for constraint in inspector.get_unique_constraints(table_name):
        column_sets.add(frozenset(constraint["column_names"]))
    for index in inspector.get_indexes(table_name):
        if index.get("unique"):
            column_sets.add(frozenset(index["column_names"]))
    return column_sets


def _unique_column_sets_from_model(table_name: str) -> set[frozenset[str]]:
    table = Base.metadata.tables[table_name]
    column_sets: set[frozenset[str]] = set()
    for column in table.columns:
        if column.unique:
            column_sets.add(frozenset({column.name}))
    for constraint in table.constraints:
        if isinstance(constraint, UniqueConstraint):
            column_sets.add(frozenset(column.name for column in constraint.columns))
    return column_sets


def test_upgrade_head_creates_every_expected_table(migrated_engine: Engine) -> None:
    tables = set(inspect(migrated_engine).get_table_names())

    assert EXPECTED_TABLES.issubset(tables), EXPECTED_TABLES - tables


def test_migrated_tables_match_the_declared_models(migrated_engine: Engine) -> None:
    inspector = inspect(migrated_engine)

    for table_name in sorted(EXPECTED_TABLES):
        migrated_columns = {column["name"] for column in inspector.get_columns(table_name)}
        model_columns = {column.name for column in Base.metadata.tables[table_name].columns}

        assert migrated_columns == model_columns, f"column drift in {table_name}"


def test_migrated_nullability_matches_the_declared_models(migrated_engine: Engine) -> None:
    inspector = inspect(migrated_engine)

    for table_name in sorted(EXPECTED_TABLES):
        migrated = {c["name"]: c["nullable"] for c in inspector.get_columns(table_name)}
        model = {c.name: c.nullable for c in Base.metadata.tables[table_name].columns}

        for column_name, model_nullable in model.items():
            assert migrated[column_name] == model_nullable, (
                f"nullability drift in {table_name}.{column_name}"
            )


def test_migrated_unique_constraints_match_the_declared_models(migrated_engine: Engine) -> None:
    for table_name in sorted(EXPECTED_TABLES):
        from_database = _unique_column_sets_from_database(migrated_engine, table_name)
        from_model = _unique_column_sets_from_model(table_name)

        assert from_model.issubset(from_database), (
            f"missing unique constraints in {table_name}: {from_model - from_database}"
        )


def test_migrated_foreign_keys_match_the_declared_models(migrated_engine: Engine) -> None:
    inspector = inspect(migrated_engine)

    for table_name in sorted(EXPECTED_TABLES):
        migrated = {
            (fk["constrained_columns"][0], fk["referred_table"])
            for fk in inspector.get_foreign_keys(table_name)
        }
        model = {
            (column.name, list(column.foreign_keys)[0].column.table.name)
            for column in Base.metadata.tables[table_name].columns
            if column.foreign_keys
        }

        assert migrated == model, f"foreign key drift in {table_name}"


def test_there_is_a_single_migration_head() -> None:
    heads = ScriptDirectory.from_config(_alembic_config()).get_heads()

    assert len(heads) == 1, heads


def test_upgrade_preserves_existing_sample_records(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "preserve_existing.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()

    command.upgrade(config, "0001_initial_foundation")
    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO universities (id, name, slug) "
                    "VALUES ('univ-1', 'Sample University', 'sample')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, is_active) "
                    "VALUES ('user-1', 'sample@example.com', 'existing-hash', 1)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO memberships (id, university_id, user_id, role) "
                    "VALUES ('membership-1', 'univ-1', 'user-1', 'owner')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO conferences "
                    "(id, university_id, source_system, source_external_id, title, year, source_payload) "
                    "VALUES ('conference-1', 'univ-1', 'legacy-source', 'legacy-42', "
                    "'Existing Conference', 2025, '{}')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO documents "
                    "(id, university_id, conference_id, kind, original_filename, storage_key, "
                    "content_type, sha256, created_by_user_id) "
                    "VALUES ('document-1', 'univ-1', 'conference-1', 'research_paper', "
                    "'existing.pdf', 'existing-file.pdf', 'application/pdf', 'sha256-existing', "
                    "'user-1')"
                )
            )
    finally:
        engine.dispose()

    command.upgrade(config, "head")
    engine = create_engine(database_url)
    try:
        with engine.connect() as connection:
            admin_flag = connection.scalar(
                text("SELECT is_platform_admin FROM users WHERE id = 'user-1'")
            )
            conference = connection.execute(
                text(
                    "SELECT university_id, source_system, source_external_id, title, year, is_active "
                    "FROM conferences WHERE id = 'conference-1'"
                )
            ).one()
            assert admin_flag in (False, 0)
            assert connection.scalar(
                text("SELECT is_active FROM universities WHERE id = 'univ-1'")
            ) in (True, 1)
            assert tuple(conference) == (
                "univ-1",
                "legacy-source",
                "legacy-42",
                "Existing Conference",
                2025,
                True,
            )
            document = connection.execute(
                text(
                    "SELECT university_id, conference_id, original_filename, storage_key, "
                    "file_size, processing_status, extraction_status, reviewed_metadata "
                    "FROM documents WHERE id = 'document-1'"
                )
            ).one()
            assert tuple(document) == (
                "univ-1",
                "conference-1",
                "existing.pdf",
                "existing-file.pdf",
                0,
                "uploaded",
                None,
                None,
            )
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_paper_book_order_migration_preserves_links_and_orders_within_each_book(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "paper_book_order.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()

    command.upgrade(config, "0006_formatting_template_records")
    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO universities (id, name, slug) "
                    "VALUES ('univ-1', 'Sample University', 'sample')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, is_active) "
                    "VALUES ('user-1', 'sample@example.com', 'hash', 1)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO conferences "
                    "(id, university_id, source_system, source_external_id, title, year, source_payload) "
                    "VALUES "
                    "('conference-1', 'univ-1', NULL, NULL, 'Existing', 2025, '{}'), "
                    "('conference-2', 'univ-1', NULL, NULL, 'New', 2026, '{}'), "
                    "('conference-3', 'univ-1', NULL, NULL, 'Already linked', 2027, '{}')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO books "
                    "(id, conference_id, kind, version, status, created_by_user_id) "
                    "VALUES "
                    "('book-v1', 'conference-1', 'research-paper', 1, 'draft', 'user-1'), "
                    "('book-v2', 'conference-1', 'research-paper', 2, 'draft', 'user-1'), "
                    "('book-v2-only', 'conference-3', 'research-paper', 2, 'draft', 'user-1')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO documents "
                    "(id, university_id, conference_id, book_id, kind, original_filename, "
                    "storage_key, content_type, sha256, created_by_user_id, created_at) "
                    "VALUES "
                    "('linked-v1', 'univ-1', 'conference-1', 'book-v1', 'research_paper', "
                    "'v1.pdf', 'v1.pdf', 'application/pdf', 'sha-v1', 'user-1', '2025-01-01'), "
                    "('linked-v2', 'univ-1', 'conference-1', 'book-v2', 'research_paper', "
                    "'v2.pdf', 'v2.pdf', 'application/pdf', 'sha-v2', 'user-1', '2025-01-02'), "
                    "('unlinked', 'univ-1', 'conference-1', NULL, 'research_paper', "
                    "'unlinked.pdf', 'unlinked.pdf', 'application/pdf', 'sha-unlinked', "
                    "'user-1', '2025-01-03'), "
                    "('needs-book', 'univ-1', 'conference-2', NULL, 'research_paper', "
                    "'needs-book.pdf', 'needs-book.pdf', 'application/pdf', 'sha-new', "
                    "'user-1', '2025-01-01'), "
                    "('already-linked', 'univ-1', 'conference-3', 'book-v2-only', "
                    "'research_paper', 'linked.pdf', 'linked.pdf', 'application/pdf', "
                    "'sha-linked', 'user-1', '2025-01-01')"
                )
            )
    finally:
        engine.dispose()

    command.upgrade(config, "head")
    engine = create_engine(database_url)
    try:
        with engine.connect() as connection:
            papers = {
                row.id: (row.book_id, row.book_position)
                for row in connection.execute(
                    text(
                        "SELECT id, book_id, book_position FROM documents "
                        "WHERE kind = 'research_paper'"
                    )
                )
            }
            assert papers["linked-v1"] == ("book-v1", 1)
            assert papers["linked-v2"] == ("book-v2", 0)
            assert papers["unlinked"] == ("book-v1", 0)
            assert papers["already-linked"] == ("book-v2-only", 0)
            assert connection.scalar(
                text(
                    "SELECT COUNT(*) FROM books WHERE conference_id = 'conference-3' "
                    "AND kind = 'research-paper' AND version = 1"
                )
            ) == 0

            new_book_id = connection.scalar(
                text(
                    "SELECT id FROM books WHERE conference_id = 'conference-2' "
                    "AND kind = 'research-paper' AND version = 1"
                )
            )
            assert new_book_id is not None
            assert papers["needs-book"] == (new_book_id, 0)
    finally:
        engine.dispose()
        get_settings.cache_clear()


@pytest.mark.parametrize("protected_data", ["platform_admin", "manual_conference"])
def test_downgrade_refuses_to_discard_new_data(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    protected_data: str,
) -> None:
    database_path = tmp_path / f"downgrade_guard_{protected_data}.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()
    command.upgrade(config, "head")

    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO universities (id, name, slug) "
                    "VALUES ('univ-1', 'Sample University', 'sample')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, is_active, is_platform_admin) "
                    "VALUES ('user-1', 'sample@example.com', 'hash', 1, :is_admin)"
                ),
                {"is_admin": protected_data == "platform_admin"},
            )
            if protected_data == "manual_conference":
                connection.execute(
                    text(
                        "INSERT INTO conferences "
                        "(id, university_id, source_system, source_external_id, title, year, source_payload) "
                        "VALUES ('conference-1', 'univ-1', NULL, NULL, 'Manual Conference', 2026, '{}')"
                    )
                )
    finally:
        engine.dispose()

    with pytest.raises(RuntimeError, match="Cannot downgrade"):
        command.downgrade(config, "0001_initial_foundation")
    get_settings.cache_clear()


def test_downgrade_base_removes_every_table(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "downgrade_check.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()

    command.upgrade(config, "head")
    command.downgrade(config, "base")

    engine = create_engine(database_url)
    try:
        remaining = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
        get_settings.cache_clear()

    assert remaining.isdisjoint(EXPECTED_TABLES), remaining


@pytest.mark.parametrize("inactive_record", ["university", "conference"])
def test_status_migration_downgrade_refuses_to_discard_inactive_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    inactive_record: str,
) -> None:
    database_path = tmp_path / f"inactive_downgrade_{inactive_record}.db"
    database_url = f"sqlite+pysqlite:///{database_path.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()
    command.upgrade(config, "head")

    engine = create_engine(database_url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO universities (id, name, slug, is_active) "
                    "VALUES ('univ-1', 'Sample University', 'sample', :is_active)"
                ),
                {"is_active": inactive_record != "university"},
            )
            if inactive_record == "conference":
                connection.execute(
                    text(
                        "INSERT INTO conferences "
                        "(id, university_id, source_system, source_external_id, title, year, "
                        "source_payload, is_active) "
                        "VALUES ('conference-1', 'univ-1', NULL, NULL, 'Sample Conference', "
                        "2026, '{}', 0)"
                    )
                )
    finally:
        engine.dispose()

    with pytest.raises(RuntimeError, match="Cannot downgrade"):
        command.downgrade(config, "0002_platform_admin_manual_conferences")
    get_settings.cache_clear()


# --------------------------------------------------------------------------------------------
# PostgreSQL migration test (opt-in).
#
# SQLite ignores VARCHAR lengths, which is how the 38-character revision ID of 0002 slipped past
# the suite above (CBM-002). This test runs the real migrations on PostgreSQL. It is skipped
# unless CBM_TEST_POSTGRES_URL points at a DISPOSABLE database, and it refuses anything that is
# not on this machine, not named like a test database, or not empty.
# --------------------------------------------------------------------------------------------
import os  # noqa: E402

from sqlalchemy.engine import make_url  # noqa: E402

POSTGRES_TEST_URL = os.environ.get("CBM_TEST_POSTGRES_URL", "")


def _guarded_postgres_url() -> str:
    url = make_url(POSTGRES_TEST_URL)
    if url.get_backend_name() != "postgresql":
        pytest.fail("CBM_TEST_POSTGRES_URL must be a PostgreSQL URL")
    if url.host not in {"localhost", "127.0.0.1", "::1"}:
        pytest.fail("Refusing to run migration tests against a non-local PostgreSQL server")
    if "test" not in (url.database or "").lower():
        pytest.fail("Refusing to run: the database name must contain 'test' to show it is disposable")
    engine = create_engine(POSTGRES_TEST_URL)
    try:
        existing = set(inspect(engine).get_table_names()) - {"alembic_version"}  # left behind by downgrade base
    finally:
        engine.dispose()
    if existing:
        pytest.fail(f"Refusing to run: the test database is not empty ({len(existing)} tables)")
    return POSTGRES_TEST_URL


@pytest.mark.skipif(not POSTGRES_TEST_URL, reason="set CBM_TEST_POSTGRES_URL to a disposable local PostgreSQL database")
def test_postgres_upgrade_check_and_downgrade_round_trip(monkeypatch: pytest.MonkeyPatch) -> None:
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    database_url = _guarded_postgres_url()
    monkeypatch.setenv("DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(database_url)
    try:
        command.upgrade(config, "head")
        with engine.connect() as connection:
            length = connection.execute(
                text(
                    "SELECT character_maximum_length FROM information_schema.columns "
                    "WHERE table_name = 'alembic_version' AND column_name = 'version_num'"
                )
            ).scalar()
            assert length is not None and length >= 64
            head = ScriptDirectory.from_config(config).get_current_head()
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar() == head
            # The migrated schema must match the models exactly.
            assert compare_metadata(MigrationContext.configure(connection), Base.metadata) == []
        command.upgrade(config, "head")  # idempotent
        command.downgrade(config, "base")
        assert set(inspect(engine).get_table_names()) <= {"alembic_version"}
    finally:
        engine.dispose()
        get_settings.cache_clear()
