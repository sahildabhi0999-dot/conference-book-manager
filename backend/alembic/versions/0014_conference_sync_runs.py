"""conference source sync history"""

from alembic import op
import sqlalchemy as sa

revision = "0014_conference_sync_runs"
down_revision = "0013_staff_invitations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conference_sync_runs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("source_system", sa.String(100), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("counts", sa.JSON(), nullable=False),
        sa.Column("error", sa.Text()),
        sa.Column("actor_user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
    )


def downgrade() -> None:
    op.drop_table("conference_sync_runs")
