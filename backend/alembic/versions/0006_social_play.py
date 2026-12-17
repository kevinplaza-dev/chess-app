"""Spectators, chat, draw offers, resignation, disconnect forfeits and rematches."""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_TERMINATION = (
    "termination IS NULL OR "
    "(result IN ('1-0', '0-1') AND termination IN ('checkmate', 'resignation', 'timeout')) "
    "OR (result = '1/2-1/2' AND termination IN ('stalemate', 'repetition', 'fifty_move', "
    "'seventy_five_move', 'insufficient_material', 'agreement', 'timeout')) "
    "OR (result = '*' AND termination = 'aborted')"
)
NEW_TERMINATION = (
    "termination IS NULL OR "
    "(result IN ('1-0', '0-1') AND termination IN ('checkmate', 'resignation', 'timeout', "
    "'abandoned')) "
    "OR (result = '1/2-1/2' AND termination IN ('stalemate', 'repetition', 'fifty_move', "
    "'seventy_five_move', 'insufficient_material', 'agreement', 'timeout', 'abandoned')) "
    "OR (result = '*' AND termination = 'aborted')"
)


def upgrade() -> None:
    op.add_column(
        "games",
        sa.Column("activity_version", sa.Integer(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column("games", sa.Column("watch_key_hash", sa.String(64), nullable=True))
    op.add_column("games", sa.Column("draw_offer_from", sa.String(1), nullable=True))
    op.add_column("games", sa.Column("white_gone_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("games", sa.Column("black_gone_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("games", sa.Column("rematch_offer_from", sa.String(1), nullable=True))
    op.add_column("games", sa.Column("rematch_game_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_games_rematch_game_id_games"),
        "games",
        "games",
        ["rematch_game_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.drop_constraint(op.f("ck_games_counters_nonnegative"), "games", type_="check")
    op.create_check_constraint(
        op.f("ck_games_counters_nonnegative"),
        "games",
        "ply_count >= 0 AND version >= 0 AND activity_version >= 0",
    )
    op.drop_constraint(op.f("ck_games_termination_result"), "games", type_="check")
    op.create_check_constraint(op.f("ck_games_termination_result"), "games", NEW_TERMINATION)
    op.create_check_constraint(
        op.f("ck_games_draw_offer_active"),
        "games",
        "draw_offer_from IS NULL OR (draw_offer_from IN ('w', 'b') AND status = 'active')",
    )
    op.create_check_constraint(
        op.f("ck_games_rematch_offer_color"),
        "games",
        "rematch_offer_from IS NULL OR rematch_offer_from IN ('w', 'b')",
    )

    op.create_table(
        "game_messages",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("game_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_game_messages")),
        sa.ForeignKeyConstraint(
            ["game_id"],
            ["games.id"],
            name=op.f("fk_game_messages_game_id_games"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_game_messages_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("game_id", "request_id", name="uq_game_messages_game_request"),
        sa.CheckConstraint(
            "char_length(body) BETWEEN 1 AND 200", name=op.f("ck_game_messages_body_length")
        ),
    )
    op.create_index("ix_game_messages_game_id", "game_messages", ["game_id", "id"])

    op.create_table(
        "game_presence",
        sa.Column("connection_id", sa.Uuid(), nullable=False),
        sa.Column("game_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("last_seen", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("connection_id", name=op.f("pk_game_presence")),
        sa.ForeignKeyConstraint(
            ["game_id"],
            ["games.id"],
            name=op.f("fk_game_presence_game_id_games"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_game_presence_user_id_users"),
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_game_presence_game_id", "game_presence", ["game_id", "user_id", "last_seen"]
    )


def downgrade() -> None:
    op.drop_table("game_presence")
    op.drop_table("game_messages")
    # `abandoned` did not exist before 0006: decisive forfeits read as
    # resignations, drawn forfeits (no mating material) as timeouts.
    op.execute(
        "UPDATE games SET termination = CASE WHEN result = '1/2-1/2' "
        "THEN 'timeout' ELSE 'resignation' END WHERE termination = 'abandoned'"
    )
    op.drop_constraint(op.f("ck_games_rematch_offer_color"), "games", type_="check")
    op.drop_constraint(op.f("ck_games_draw_offer_active"), "games", type_="check")
    op.drop_constraint(op.f("ck_games_termination_result"), "games", type_="check")
    op.create_check_constraint(op.f("ck_games_termination_result"), "games", OLD_TERMINATION)
    op.drop_constraint(op.f("ck_games_counters_nonnegative"), "games", type_="check")
    op.create_check_constraint(
        op.f("ck_games_counters_nonnegative"), "games", "ply_count >= 0 AND version >= 0"
    )
    op.drop_constraint(op.f("fk_games_rematch_game_id_games"), "games", type_="foreignkey")
    for column in (
        "rematch_game_id",
        "rematch_offer_from",
        "black_gone_at",
        "white_gone_at",
        "draw_offer_from",
        "watch_key_hash",
        "activity_version",
    ):
        op.drop_column("games", column)
