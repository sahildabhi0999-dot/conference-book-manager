"""annual subscriptions: plans, payments, webhook events, subscriptions; paid registrations

Only adds. Existing registration requests keep working: they get flow='review' and keep their
password hashes. Three sample plans are inserted with is_placeholder=true; the public site labels
them and they cannot be charged with live payment keys until an operator sets real prices.
"""

import uuid

import sqlalchemy as sa
from alembic import op

revision = "0015_subscriptions_payments"
down_revision = "0014_conference_sync_runs"
branch_labels = None
depends_on = None

OLD_STATUSES = "status IN ('pending', 'approved', 'rejected')"
NEW_STATUSES = "status IN ('pending', 'approved', 'rejected', 'awaiting_payment', 'superseded')"


def upgrade() -> None:
    plans = op.create_table(
        "subscription_plans",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("code", sa.String(50), nullable=False, unique=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("summary", sa.String(500), nullable=False),
        sa.Column("price_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("duration_months", sa.Integer(), nullable=False),
        sa.Column("features", sa.JSON(), nullable=False),
        sa.Column("limits", sa.JSON(), nullable=False),
        sa.Column("is_placeholder", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_featured", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("price_minor >= 0", name="ck_subscription_plans_price"),
    )

    with op.batch_alter_table("universities") as batch:
        batch.add_column(sa.Column("organization_type", sa.String(30), nullable=False, server_default="university"))
        batch.add_column(sa.Column("organization_code", sa.String(20)))
        batch.create_unique_constraint("uq_universities_organization_code", ["organization_code"])

    with op.batch_alter_table("university_registration_requests") as batch:
        batch.alter_column("password_hash", existing_type=sa.String(255), nullable=True)
        batch.drop_constraint("ck_university_registration_status", type_="check")
        batch.create_check_constraint("ck_university_registration_status", NEW_STATUSES)
        batch.add_column(sa.Column("flow", sa.String(20), nullable=False, server_default="review"))
        batch.add_column(sa.Column("organization_type", sa.String(30), nullable=False, server_default="university"))
        batch.add_column(sa.Column("designation", sa.String(255)))
        batch.add_column(sa.Column("phone", sa.String(40)))
        batch.add_column(sa.Column("website", sa.String(500)))
        batch.add_column(sa.Column("address", sa.String(1000)))
        batch.add_column(sa.Column("plan_id", sa.String(36)))
        batch.add_column(sa.Column("access_key_hash", sa.String(64)))
        batch.add_column(sa.Column("activation_email_status", sa.String(20)))
        batch.create_foreign_key(
            "fk_university_registration_requests_plan_id", "subscription_plans", ["plan_id"], ["id"], ondelete="SET NULL"
        )
        batch.create_unique_constraint("uq_university_registration_requests_access_key_hash", ["access_key_hash"])

    op.create_table(
        "payments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "registration_id",
            sa.String(36),
            sa.ForeignKey("university_registration_requests.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("plan_id", sa.String(36), sa.ForeignKey("subscription_plans.id", ondelete="SET NULL")),
        sa.Column("provider", sa.String(20), nullable=False),
        sa.Column("provider_order_id", sa.String(100), nullable=False, unique=True),
        sa.Column("provider_payment_id", sa.String(100), unique=True),
        sa.Column("amount_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("failure_reason", sa.String(500)),
        sa.Column("verified_via", sa.String(20)),
        sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('created', 'paid', 'failed', 'amount_mismatch', 'needs_refund')", name="ck_payments_status"),
    )
    op.create_index("ix_payments_registration_id", "payments", ["registration_id"])
    op.create_index("ix_payments_status", "payments", ["status"])

    op.create_table(
        "payment_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("provider", sa.String(20), nullable=False),
        sa.Column("event_id", sa.String(100), nullable=False),
        sa.Column("event_type", sa.String(100), nullable=False),
        sa.Column("payment_id", sa.String(36), sa.ForeignKey("payments.id", ondelete="SET NULL")),
        sa.Column("outcome", sa.String(50), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("provider", "event_id", name="uq_payment_events_provider_event"),
    )

    op.create_table(
        "subscriptions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False),
        sa.Column("plan_id", sa.String(36), sa.ForeignKey("subscription_plans.id", ondelete="SET NULL")),
        sa.Column("payment_id", sa.String(36), sa.ForeignKey("payments.id", ondelete="RESTRICT"), nullable=False, unique=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("status IN ('active', 'expired', 'cancelled')", name="ck_subscriptions_status"),
    )
    op.create_index("ix_subscriptions_university_id", "subscriptions", ["university_id"])

    # Sample plans. Prices are placeholders (is_placeholder=true) until an operator sets real ones.
    op.bulk_insert(
        plans,
        [
            {
                "id": str(uuid.uuid4()),
                "code": "department",
                "name": "Department",
                "summary": "For a department or society running one or two conferences a year.",
                "price_minor": 2499900,
                "currency": "INR",
                "duration_months": 12,
                "features": [
                    "Research Paper and Poster Books",
                    "Paper import, review and ordering",
                    "Front matter, formatting templates and preview",
                    "Print-ready PDF generation",
                    "Email support",
                ],
                "limits": {"conferences_per_year": 2, "staff_seats": 5},
                "is_placeholder": True,
                "is_active": True,
                "is_featured": False,
                "sort_order": 1,
            },
            {
                "id": str(uuid.uuid4()),
                "code": "institution",
                "name": "Institution",
                "summary": "For a university that publishes proceedings across several schools.",
                "price_minor": 7499900,
                "currency": "INR",
                "duration_months": 12,
                "features": [
                    "Everything in Department",
                    "Owner, editor and viewer roles for your staff",
                    "Background generation for large books",
                    "Generation history and audit log",
                    "Priority email support",
                ],
                "limits": {"conferences_per_year": 8, "staff_seats": 25},
                "is_placeholder": True,
                "is_active": True,
                "is_featured": True,
                "sort_order": 2,
            },
            {
                "id": str(uuid.uuid4()),
                "code": "consortium",
                "name": "Consortium",
                "summary": "For organizers and university groups with a full annual program.",
                "price_minor": 17999900,
                "currency": "INR",
                "duration_months": 12,
                "features": [
                    "Everything in Institution",
                    "Read-only sync from your conference database",
                    "Onboarding session for your team",
                ],
                "limits": {"conferences_per_year": None, "staff_seats": None},
                "is_placeholder": True,
                "is_active": True,
                "is_featured": False,
                "sort_order": 3,
            },
        ],
    )


def downgrade() -> None:
    connection = op.get_bind()
    paid = connection.execute(sa.text("SELECT COUNT(*) FROM payments")).scalar()
    subscription_flow = connection.execute(
        sa.text("SELECT COUNT(*) FROM university_registration_requests WHERE flow = 'subscription'")
    ).scalar()
    if paid or subscription_flow:
        raise RuntimeError(
            "Cannot downgrade below 0015: payments or subscription registrations exist and would be lost."
        )
    op.drop_index("ix_subscriptions_university_id", table_name="subscriptions")
    op.drop_table("subscriptions")
    op.drop_table("payment_events")
    op.drop_index("ix_payments_status", table_name="payments")
    op.drop_index("ix_payments_registration_id", table_name="payments")
    op.drop_table("payments")
    with op.batch_alter_table("university_registration_requests") as batch:
        batch.drop_constraint("uq_university_registration_requests_access_key_hash", type_="unique")
        batch.drop_constraint("fk_university_registration_requests_plan_id", type_="foreignkey")
        for column in ("activation_email_status", "access_key_hash", "plan_id", "address", "website", "phone", "designation", "organization_type", "flow"):
            batch.drop_column(column)
        batch.drop_constraint("ck_university_registration_status", type_="check")
        batch.create_check_constraint("ck_university_registration_status", OLD_STATUSES)
        batch.alter_column("password_hash", existing_type=sa.String(255), nullable=False)
    with op.batch_alter_table("universities") as batch:
        batch.drop_constraint("uq_universities_organization_code", type_="unique")
        batch.drop_column("organization_code")
        batch.drop_column("organization_type")
    op.drop_table("subscription_plans")
