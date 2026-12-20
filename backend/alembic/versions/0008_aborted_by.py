"""Phase 14: remember which seat aborted a rated queue game, for the abort cooldown."""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("games", sa.Column("aborted_by", sa.String(1), nullable=True))
    op.create_check_constraint(
        op.f("ck_games_aborted_by_seat"),
        "games",
        "aborted_by IS NULL OR (aborted_by IN ('w', 'b') AND status = 'aborted')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_games_aborted_by_seat"), "games", type_="check")
    op.drop_column("games", "aborted_by")
