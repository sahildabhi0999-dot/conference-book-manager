"""add separate platform admins and platform-managed conferences"""

from alembic import op
import sqlalchemy as sa

revision = "0002_platform_admin_manual_conferences"
down_revision = "0001_initial_foundation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("is_platform_admin", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    with op.batch_alter_table("conferences") as batch_op:
        batch_op.alter_column(
            "source_system",
            existing_type=sa.String(length=100),
            nullable=True,
        )
        batch_op.alter_column(
            "source_external_id",
            existing_type=sa.String(length=255),
            nullable=True,
        )
        batch_op.create_check_constraint(
            "ck_conference_source_pair",
            "(source_system IS NULL AND source_external_id IS NULL) OR "
            "(source_system IS NOT NULL AND source_external_id IS NOT NULL)",
        )


def downgrade() -> None:
    connection = op.get_bind()
    has_platform_admin = connection.execute(
        sa.text("SELECT 1 FROM users WHERE is_platform_admin IS TRUE LIMIT 1")
    ).first()
    has_platform_managed_conference = connection.execute(
        sa.text(
            "SELECT 1 FROM conferences "
            "WHERE source_system IS NULL AND source_external_id IS NULL LIMIT 1"
        )
    ).first()
    if has_platform_admin or has_platform_managed_conference:
        raise RuntimeError(
            "Cannot downgrade while platform administrators or platform-managed conferences exist."
        )

    with op.batch_alter_table("conferences") as batch_op:
        batch_op.drop_constraint("ck_conference_source_pair", type_="check")
        batch_op.alter_column(
            "source_system",
            existing_type=sa.String(length=100),
            nullable=False,
        )
        batch_op.alter_column(
            "source_external_id",
            existing_type=sa.String(length=255),
            nullable=False,
        )
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("is_platform_admin")
