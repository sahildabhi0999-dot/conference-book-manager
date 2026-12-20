from alembic import context
from sqlalchemy import Connection, engine_from_config, pool, text
from app.config import get_settings
from app.database import Base
import app.models  # noqa: F401

config = context.config
config.set_main_option("sqlalchemy.url", get_settings().database_url)
target_metadata = Base.metadata

# Alembic creates ``alembic_version.version_num`` as VARCHAR(32), but revision
# ``0002_platform_admin_manual_conferences`` is 38 characters long. PostgreSQL enforces the
# limit (SQLite does not), so ``alembic upgrade head`` failed on a fresh PostgreSQL database.
# Revision IDs are kept exactly as published; the version column is widened instead.
VERSION_NUM_LENGTH = 255


def ensure_wide_version_table(connection: Connection) -> None:
    """Create ``alembic_version`` with a wide column, or widen an existing narrow one.

    Idempotent and PostgreSQL-only; other databases are left to Alembic's default. Runs in its
    own committed transaction before the migrations, so Alembic's own ``checkfirst`` creation
    finds the table already present and leaves it alone.
    """
    if connection.dialect.name != "postgresql":
        return
    with connection.begin():
        connection.execute(
            text(
                "CREATE TABLE IF NOT EXISTS alembic_version ("
                f"version_num VARCHAR({VERSION_NUM_LENGTH}) NOT NULL, "
                "CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num))"
            )
        )
        current_length = connection.execute(
            text(
                "SELECT character_maximum_length FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'alembic_version' "
                "AND column_name = 'version_num'"
            )
        ).scalar()
        if current_length is not None and current_length < VERSION_NUM_LENGTH:
            # Increasing a varchar length is a catalog-only change in PostgreSQL: no table rewrite.
            connection.execute(
                text(f"ALTER TABLE alembic_version ALTER COLUMN version_num TYPE VARCHAR({VERSION_NUM_LENGTH})")
            )


def run_migrations_offline() -> None:
    context.configure(url=config.get_main_option("sqlalchemy.url"), target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(config.get_section(config.config_ini_section, {}), prefix="sqlalchemy.", poolclass=pool.NullPool)
    with connectable.connect() as connection:
        ensure_wide_version_table(connection)
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
