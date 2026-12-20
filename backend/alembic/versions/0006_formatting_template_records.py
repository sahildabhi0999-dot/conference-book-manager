"""add persistent per-book formatting templates"""

from alembic import op
import sqlalchemy as sa

revision = "0006_formatting_template_records"
down_revision = "0005_front_matter_records"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "formatting_template_records",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("conference_id", sa.String(length=36), sa.ForeignKey("conferences.id", ondelete="CASCADE"), nullable=False),
        sa.Column("book_id", sa.String(length=36), sa.ForeignKey("books.id", ondelete="CASCADE"), nullable=False),
        sa.Column("settings_json", sa.JSON(), nullable=False),
        sa.Column("created_by_user_id", sa.String(length=36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("updated_by_user_id", sa.String(length=36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("book_id", name="uq_formatting_template_record_book"),
    )
    op.create_index("ix_formatting_template_records_conference_id", "formatting_template_records", ["conference_id"])
    op.create_index("ix_formatting_template_records_book_id", "formatting_template_records", ["book_id"])


def downgrade() -> None:
    op.drop_index("ix_formatting_template_records_book_id", table_name="formatting_template_records")
    op.drop_index("ix_formatting_template_records_conference_id", table_name="formatting_template_records")
    op.drop_table("formatting_template_records")