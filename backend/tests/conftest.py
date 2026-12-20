"""Shared pytest fixtures.

The integration tests run against an in-memory SQLite database so that ``pytest`` needs no
running server. PostgreSQL-specific behaviour is covered separately by
``test_migrations.py``, which executes the real Alembic migration script.

The environment variables are set before ``app`` is imported: ``Settings`` reads the
environment when it is instantiated and ``app.database`` builds its engine at import time.
"""

import os

os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["JWT_SECRET"] = "test-secret-that-is-long-enough-for-local-tests"
os.environ["APP_ENVIRONMENT"] = "development"
os.environ["PUBLIC_REGISTRATION_ENABLED"] = "true"
os.environ["PLATFORM_ADMIN_BOOTSTRAP_ENABLED"] = "false"
# Tests run generation jobs explicitly (app.generation_jobs.process_next), not on a thread.
os.environ["JOB_WORKER_ENABLED"] = "false"

from collections.abc import Iterator  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import Session, sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.database import Base, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.rate_limit import reset_limiters  # noqa: E402

IN_MEMORY_SQLITE = "sqlite+pysqlite:///:memory:"


@pytest.fixture(autouse=True)
def _isolated_file_storage(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Every test writes uploads and generated PDFs to its own temporary folder.

    Without this, tests that do not request a storage fixture fall back to the default
    ``var/papers`` folder, which is where real uploaded papers, posters and PDFs live.
    Tests that need a specific folder still override ``PAPER_STORAGE_DIR`` themselves.
    """
    from app.config import get_settings

    monkeypatch.setenv("PAPER_STORAGE_DIR", str(tmp_path_factory.mktemp("storage")))
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture(autouse=True)
def _fresh_rate_limits() -> Iterator[None]:
    """Failed-login counters live in memory, so every test starts with clean ones."""
    reset_limiters()
    yield
    reset_limiters()


@pytest.fixture()
def db() -> Iterator[Session]:
    """A session bound to a private in-memory database, dropped after the test.

    ``StaticPool`` keeps a single connection alive so every thread served by
    ``TestClient`` observes the same in-memory schema.
    """
    engine = create_engine(
        IN_MEMORY_SQLITE,
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with session_factory() as session:
        yield session
    Base.metadata.drop_all(engine)
    engine.dispose()


@pytest.fixture()
def client(db: Session) -> Iterator[TestClient]:
    """A ``TestClient`` whose database dependency yields the shared test session."""

    def override_get_db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()
