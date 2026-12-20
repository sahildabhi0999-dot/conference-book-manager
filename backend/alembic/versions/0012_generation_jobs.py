"""background book generation jobs"""

from alembic import op
import sqlalchemy as sa

revision = "0012_generation_jobs"
down_revision = "0011_generated_books"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "generation_jobs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conference_id", sa.String(36), sa.ForeignKey("conferences.id", ondelete="CASCADE"), nullable=False),
        sa.Column("book_type", sa.String(30), nullable=False),
        sa.Column("options_json", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("progress_done", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("progress_total", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cancel_requested", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("error", sa.String(500)),
        sa.Column("warnings_json", sa.JSON()),
        sa.Column("download_id", sa.String(36), sa.ForeignKey("generated_books.id", ondelete="SET NULL")),
        sa.Column("worker", sa.String(100)),
        sa.Column("created_by_user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("heartbeat_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')", name="ck_generation_jobs_status"
        ),
    )
    op.create_index("ix_generation_jobs_university_id", "generation_jobs", ["university_id"])
    op.create_index("ix_generation_jobs_conference_id", "generation_jobs", ["conference_id"])
    op.create_index("ix_generation_jobs_status", "generation_jobs", ["status"])
    op.create_index(
        "uq_generation_jobs_active",
        "generation_jobs",
        ["conference_id", "book_type"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )


def downgrade() -> None:
    op.drop_index("uq_generation_jobs_active", table_name="generation_jobs")
    op.drop_index("ix_generation_jobs_status", table_name="generation_jobs")
    op.drop_index("ix_generation_jobs_conference_id", table_name="generation_jobs")
    op.drop_index("ix_generation_jobs_university_id", table_name="generation_jobs")
    op.drop_table("generation_jobs")
