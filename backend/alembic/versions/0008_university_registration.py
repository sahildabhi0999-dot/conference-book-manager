"""add university registration requests (pending Platform Admin approval)

PREPARED ONLY. Do not apply to a live database without explicit approval.
"""

from alembic import op
import sqlalchemy as sa

revision = "0008_university_registration"
down_revision = "0007_paper_book_order"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "university_registration_requests",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("university_name", sa.String(length=255), nullable=False),
        sa.Column("requested_slug", sa.String(length=100), nullable=False),
        sa.Column("contact_name", sa.String(length=255), nullable=False),
        sa.Column("contact_email", sa.String(length=320), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("decision_reason", sa.String(length=500), nullable=True),
        sa.Column("reviewed_by_user_id", sa.String(length=36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("university_id", sa.String(length=36), sa.ForeignKey("universities.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')",
            name="ck_university_registration_status",
        ),
    )
    op.create_index("ix_university_registration_requests_contact_email", "university_registration_requests", ["contact_email"])
    op.create_index("ix_university_registration_requests_status", "university_registration_requests", ["status"])


def downgrade() -> None:
    op.drop_index("ix_university_registration_requests_status", table_name="university_registration_requests")
    op.drop_index("ix_university_registration_requests_contact_email", table_name="university_registration_requests")
    op.drop_table("university_registration_requests")
