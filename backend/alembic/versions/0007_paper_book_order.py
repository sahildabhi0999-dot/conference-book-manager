"""persist research paper order within a book"""

from alembic import op
import sqlalchemy as sa
import uuid

revision = "0007_paper_book_order"
down_revision = "0006_formatting_template_records"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("book_position", sa.Integer(), nullable=False, server_default="0"),
    )

    connection = op.get_bind()
    conferences = connection.execute(
        sa.text(
            "SELECT conference_id, MIN(created_by_user_id) FROM documents "
            "WHERE kind = 'research_paper' AND conference_id IS NOT NULL "
            "AND book_id IS NULL "
            "GROUP BY conference_id"
        )
    ).all()
    for conference_id, creator_id in conferences:
        book_id = connection.execute(
            sa.text(
                "SELECT id FROM books WHERE conference_id = :conference_id "
                "AND kind = 'research-paper' AND version = 1"
            ),
            {"conference_id": conference_id},
        ).scalar_one_or_none()
        if book_id is None:
            book_id = str(uuid.uuid4())
            connection.execute(
                sa.text(
                    "INSERT INTO books "
                    "(id, conference_id, kind, version, status, created_by_user_id) "
                    "VALUES (:id, :conference_id, 'research-paper', 1, 'draft', :creator_id)"
                ),
                {
                    "id": book_id,
                    "conference_id": conference_id,
                    "creator_id": creator_id,
                },
            )
        connection.execute(
            sa.text(
                "UPDATE documents SET book_id = :book_id "
                "WHERE conference_id = :conference_id AND kind = 'research_paper' "
                "AND book_id IS NULL"
            ),
            {"book_id": book_id, "conference_id": conference_id},
        )

    documents = connection.execute(
        sa.text(
            "SELECT id, book_id FROM documents "
            "WHERE kind = 'research_paper' AND conference_id IS NOT NULL "
            "AND book_id IS NOT NULL "
            "ORDER BY book_id, created_at DESC, id"
        )
    ).all()
    positions: dict[str, int] = {}
    for document_id, book_id in documents:
        position = positions.get(book_id, 0)
        connection.execute(
            sa.text("UPDATE documents SET book_position = :position WHERE id = :id"),
            {"position": position, "id": document_id},
        )
        positions[book_id] = position + 1


def downgrade() -> None:
    op.drop_column("documents", "book_position")