"""persist paper import and review state"""

from alembic import op
import sqlalchemy as sa

revision = "0004_paper_import"
down_revision = "0003_management_status"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("file_size", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "documents",
        sa.Column(
            "processing_status",
            sa.String(length=30),
            server_default="uploaded",
            nullable=False,
        ),
    )
    op.add_column("documents", sa.Column("extraction_status", sa.String(length=30)))
    op.add_column("documents", sa.Column("extraction_error", sa.String(length=500)))
    op.add_column("documents", sa.Column("extracted_metadata", sa.JSON()))
    op.add_column("documents", sa.Column("reviewed_metadata", sa.JSON()))


def downgrade() -> None:
    op.drop_column("documents", "reviewed_metadata")
    op.drop_column("documents", "extracted_metadata")
    op.drop_column("documents", "extraction_error")
    op.drop_column("documents", "extraction_status")
    op.drop_column("documents", "processing_status")
    op.drop_column("documents", "file_size")
