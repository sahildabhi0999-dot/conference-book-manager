"""initial secure multi-tenant foundation"""
from alembic import op
import sqlalchemy as sa

revision = "0001_initial_foundation"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("universities", sa.Column("id", sa.String(36), primary_key=True), sa.Column("name", sa.String(255), nullable=False), sa.Column("slug", sa.String(100), nullable=False, unique=True), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False))
    op.create_table("users", sa.Column("id", sa.String(36), primary_key=True), sa.Column("email", sa.String(320), nullable=False, unique=True), sa.Column("password_hash", sa.String(255), nullable=False), sa.Column("is_active", sa.Boolean(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False))
    op.create_table("memberships", sa.Column("id", sa.String(36), primary_key=True), sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False), sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("role", sa.String(20), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False), sa.UniqueConstraint("university_id", "user_id", name="uq_membership_university_user"))
    op.create_table("conferences", sa.Column("id", sa.String(36), primary_key=True), sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False), sa.Column("source_system", sa.String(100), nullable=False), sa.Column("source_external_id", sa.String(255), nullable=False), sa.Column("title", sa.String(500), nullable=False), sa.Column("year", sa.Integer(), nullable=False), sa.Column("source_payload", sa.JSON(), nullable=False), sa.Column("source_synced_at", sa.DateTime(timezone=True)), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False), sa.UniqueConstraint("university_id", "source_system", "source_external_id", name="uq_conference_source"))
    op.create_table("books", sa.Column("id", sa.String(36), primary_key=True), sa.Column("conference_id", sa.String(36), sa.ForeignKey("conferences.id", ondelete="CASCADE"), nullable=False), sa.Column("kind", sa.String(30), nullable=False), sa.Column("version", sa.Integer(), nullable=False), sa.Column("status", sa.String(50), nullable=False), sa.Column("created_by_user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False), sa.UniqueConstraint("conference_id", "kind", "version", name="uq_book_conference_kind_version"))
    op.create_table("documents", sa.Column("id", sa.String(36), primary_key=True), sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False), sa.Column("conference_id", sa.String(36), sa.ForeignKey("conferences.id", ondelete="SET NULL")), sa.Column("book_id", sa.String(36), sa.ForeignKey("books.id", ondelete="SET NULL")), sa.Column("kind", sa.String(50), nullable=False), sa.Column("original_filename", sa.String(512), nullable=False), sa.Column("storage_key", sa.String(1024), nullable=False, unique=True), sa.Column("content_type", sa.String(255), nullable=False), sa.Column("sha256", sa.String(64), nullable=False), sa.Column("created_by_user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False))
    op.create_table("document_versions", sa.Column("id", sa.String(36), primary_key=True), sa.Column("document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=False), sa.Column("version", sa.Integer(), nullable=False), sa.Column("storage_key", sa.String(1024), nullable=False, unique=True), sa.Column("sha256", sa.String(64), nullable=False), sa.Column("created_by_user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False), sa.UniqueConstraint("document_id", "version", name="uq_document_version"))
    op.create_table("audit_events", sa.Column("id", sa.String(36), primary_key=True), sa.Column("university_id", sa.String(36), sa.ForeignKey("universities.id", ondelete="CASCADE"), nullable=False), sa.Column("actor_user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")), sa.Column("action", sa.String(100), nullable=False), sa.Column("entity_type", sa.String(100), nullable=False), sa.Column("entity_id", sa.String(36), nullable=False), sa.Column("details", sa.JSON(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False))
    for table, column in [("universities", "slug"), ("users", "email"), ("memberships", "university_id"), ("memberships", "user_id"), ("conferences", "university_id"), ("books", "conference_id"), ("documents", "university_id"), ("documents", "conference_id"), ("documents", "book_id"), ("documents", "sha256"), ("document_versions", "document_id"), ("audit_events", "university_id"), ("audit_events", "actor_user_id"), ("audit_events", "created_at")]:
        op.create_index(f"ix_{table}_{column}", table, [column])


def downgrade() -> None:
    op.drop_table("audit_events")
    op.drop_table("document_versions")
    op.drop_table("documents")
    op.drop_table("books")
    op.drop_table("conferences")
    op.drop_table("memberships")
    op.drop_table("users")
    op.drop_table("universities")
