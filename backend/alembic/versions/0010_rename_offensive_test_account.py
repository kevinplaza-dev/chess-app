"""Rename the one existing account whose username the new sign-up filter refuses.

It was made to test sign-up before app/services/username_filter.py existed. Only the
username changes; its sign-in email, ratings and games stay as they are.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE users SET username = 'player_' || left(replace(id::text, '-', ''), 8)"
        " WHERE username = 'nigger'"
    )


def downgrade() -> None:
    """The old name is deliberately not restored."""
