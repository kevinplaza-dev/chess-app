"""Public profiles: avatar storage and a per-speed rating history index."""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_avatars",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column(
            "content_type",
            sa.String(32),
            server_default=sa.text("'image/webp'"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "octet_length(content) <= 262144", name=op.f("ck_user_avatars_content_size")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_avatars_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_user_avatars")),
    )
    op.create_index(
        "ix_rating_changes_user_speed_created",
        "rating_changes",
        ["user_id", "speed", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_rating_changes_user_speed_created", table_name="rating_changes")
    op.drop_table("user_avatars")
    # Keys would point at avatars that no longer exist.
    op.execute("UPDATE users SET avatar_key = NULL")
