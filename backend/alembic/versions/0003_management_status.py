"""add active status to universities and conferences"""

from alembic import op
import sqlalchemy as sa

revision = "0003_management_status"
down_revision = "0002_platform_admin_manual_conferences"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "universities",
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column(
        "conferences",
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    connection = op.get_bind()
    has_inactive_university = connection.execute(
        sa.text("SELECT 1 FROM universities WHERE is_active IS FALSE LIMIT 1")
    ).first()
    has_inactive_conference = connection.execute(
        sa.text("SELECT 1 FROM conferences WHERE is_active IS FALSE LIMIT 1")
    ).first()
    if has_inactive_university or has_inactive_conference:
        raise RuntimeError(
            "Cannot downgrade while inactive universities or conferences exist."
        )

    op.drop_column("conferences", "is_active")
    op.drop_column("universities", "is_active")
