"""Final review: drop the duplicate rating_changes user_id index.

ix_rating_changes_user_id is a strict prefix of ix_rating_changes_user_speed_created
(0007), which serves every user_id lookup and the (user_id, speed) foreign key just as
well. Measurements: docs/perf/DATABASE_WEBSOCKET.md.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("ix_rating_changes_user_id", table_name="rating_changes")


def downgrade() -> None:
    op.create_index("ix_rating_changes_user_id", "rating_changes", ["user_id"], unique=False)
