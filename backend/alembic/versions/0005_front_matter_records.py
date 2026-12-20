"""add persistent per-book front matter records and assets"""

from alembic import op
import sqlalchemy as sa


revision = "0005_front_matter_records"
down_revision = "0004_paper_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "front_matter_records",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("conference_id", sa.String(length=36), sa.ForeignKey("conferences.id", ondelete="CASCADE"), nullable=False),
        sa.Column("book_id", sa.String(length=36), sa.ForeignKey("books.id", ondelete="CASCADE"), nullable=False),
        sa.Column("metadata_json", sa.JSON(), nullable=False),
        sa.Column("content_json", sa.JSON(), nullable=False),
        sa.Column("created_by_user_id", sa.String(length=36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("updated_by_user_id", sa.String(length=36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("book_id", name="uq_front_matter_record_book"),
    )
    op.create_index("ix_front_matter_records_conference_id", "front_matter_records", ["conference_id"])
    op.create_index("ix_front_matter_records_book_id", "front_matter_records", ["book_id"])
    op.create_table(
        "front_matter_assets",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("record_id", sa.String(length=36), sa.ForeignKey("front_matter_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("section", sa.String(length=30), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("kind", sa.String(length=30), nullable=False),
        sa.Column("original_filename", sa.String(length=512), nullable=False),
        sa.Column("storage_key", sa.String(length=1024), nullable=False, unique=True),
        sa.Column("content_type", sa.String(length=255), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("file_size", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("record_id", "section", "position", name="uq_front_matter_asset_position"),
    )
    op.create_index("ix_front_matter_assets_record_id", "front_matter_assets", ["record_id"])


def downgrade() -> None:
    op.drop_index("ix_front_matter_assets_record_id", table_name="front_matter_assets")
    op.drop_table("front_matter_assets")
    op.drop_index("ix_front_matter_records_book_id", table_name="front_matter_records")
    op.drop_index("ix_front_matter_records_conference_id", table_name="front_matter_records")
    op.drop_table("front_matter_records")
