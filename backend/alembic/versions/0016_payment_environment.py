"""payments.environment, and a rule that TEST / MOCK payments exist only in development or test

Only adds. Existing payments keep environment NULL (not recorded before this migration); their
provider is unchanged. The check constraint guarantees that a row with provider='mock' (the
development payment simulator) is always labelled as made in development or test.
"""

import sqlalchemy as sa
from alembic import op

revision = "0016_payment_environment"
down_revision = "0015_subscriptions_payments"
branch_labels = None
depends_on = None

# COALESCE: in SQL a CHECK that evaluates to NULL passes, so an empty environment must not slip through.
MOCK_RULE = "provider <> 'mock' OR COALESCE(environment, '') IN ('development', 'test')"


def upgrade() -> None:
    with op.batch_alter_table("payments") as batch:
        batch.add_column(sa.Column("environment", sa.String(20)))
        batch.create_check_constraint("ck_payments_mock_environment", MOCK_RULE)


def downgrade() -> None:
    with op.batch_alter_table("payments") as batch:
        batch.drop_constraint("ck_payments_mock_environment", type_="check")
        batch.drop_column("environment")
