"""store generated book PDFs

PREPARED ONLY. Do not apply to a live database without explicit approval.
"""

from alembic import op
import sqlalchemy as sa

revision = "0011_generated_books"
down_revision = "0010_session_revocation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "generated_books",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("university_id", sa.String(length=36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conference_id", sa.String(length=36), sa.ForeignKey("conferences.id", ondelete="CASCADE"), nullable=False),
        sa.Column("book_type", sa.String(length=30), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("storage_key", sa.String(length=1024), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("page_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("options_json", sa.JSON(), nullable=True),
        sa.Column("created_by_user_id", sa.String(length=36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_generated_books_university_id", "generated_books", ["university_id"])
    op.create_index("ix_generated_books_conference_id", "generated_books", ["conference_id"])
    op.create_index("ix_generated_books_storage_key", "generated_books", ["storage_key"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_generated_books_storage_key", table_name="generated_books")
    op.drop_index("ix_generated_books_conference_id", table_name="generated_books")
    op.drop_index("ix_generated_books_university_id", table_name="generated_books")
    op.drop_table("generated_books")
