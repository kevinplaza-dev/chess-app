"""Round trips of migration 0006 on the dedicated test database.

The CLI runs in a subprocess with DATABASE_URL pointed at TEST_DATABASE_URL, the same
way the Compose test service runs `alembic upgrade head`. Every test leaves the
database at head and empty, whatever happens.
"""

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Connection, Engine, create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

from app.db import models  # noqa: F401 -- register every model with Base.metadata
from app.db.base import Base

BACKEND = Path(__file__).resolve().parents[2]
NEW_TABLES = ("game_messages", "game_presence")
NEW_GAME_COLUMNS = {
    "activity_version",
    "watch_key_hash",
    "draw_offer_from",
    "white_gone_at",
    "black_gone_at",
    "rematch_offer_from",
    "rematch_game_id",
}
OLD_TABLES = ("users", "user_ratings", "games", "moves", "rating_changes", "imported_games")
CHANGED_CHECKS = (
    ("games", "ck_games_termination_result"),
    ("games", "ck_games_counters_nonnegative"),
    ("games", "ck_games_draw_offer_active"),
    ("games", "ck_games_rematch_offer_color"),
    ("game_messages", "ck_game_messages_body_length"),
)
SCRATCH = "migtest_model_ddl"
HASH = "$2b$04$" + "a" * 53


@pytest.fixture
def engine() -> Iterator[Engine]:
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL or run the Compose test service")
    database = make_url(url).database
    if not database or not database.endswith("_test"):
        pytest.fail("Migration tests require a dedicated database ending in _test")
    engine = create_engine(url)
    alembic("upgrade", "head")
    truncate(engine)
    try:
        yield engine
    finally:
        try:
            alembic("upgrade", "head")
            truncate(engine)
        finally:
            engine.dispose()


def alembic(*args: str) -> None:
    env = {**os.environ, "DATABASE_URL": os.environ["TEST_DATABASE_URL"]}
    completed = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr


def truncate(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.execute(text("TRUNCATE TABLE users CASCADE"))


def revision(engine: Engine) -> str:
    with engine.connect() as connection:
        return str(connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one())


def user(connection: Connection, name: str) -> UUID:
    user_id = uuid4()
    connection.execute(
        text(
            "INSERT INTO users (id, username, email, password_hash) "
            "VALUES (:id, :name, :email, :hash)"
        ),
        {"id": user_id, "name": name, "email": f"{name}@example.com", "hash": HASH},
    )
    return user_id


def game(connection: Connection, **values: Any) -> UUID:
    row: dict[str, Any] = {
        "id": uuid4(),
        "kind": "multiplayer",
        "status": "finished",
        "white_user_id": None,
        "black_user_id": None,
        "ai_level": None,
        "rated": False,
        "speed": "blitz",
        "initial_time_ms": 180000,
        "increment_ms": 2000,
        "white_remaining_ms": 170000,
        "black_remaining_ms": 165000,
        "result": "1-0",
        "termination": "checkmate",
        "ended": True,
        **values,
    }
    connection.execute(
        text(
            "INSERT INTO games (id, kind, status, white_user_id, black_user_id, ai_level, rated, "
            "speed, initial_time_ms, increment_ms, initial_fen, current_fen, ply_count, version, "
            "white_remaining_ms, black_remaining_ms, turn_started_at, first_move_deadline, "
            "result, termination, ended_at, created_at) VALUES (:id, :kind, :status, "
            ":white_user_id, :black_user_id, :ai_level, :rated, :speed, :initial_time_ms, "
            ":increment_ms, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', "
            "'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 1, 1, "
            ":white_remaining_ms, :black_remaining_ms, "
            "CASE WHEN :active THEN now() END, "
            "CASE WHEN :active THEN now() + interval '30 seconds' END, "
            ":result, :termination, CASE WHEN :ended THEN now() + interval '1 minute' END, "
            "now() - interval '1 hour')"
        ),
        {**row, "active": row["status"] == "active"},
    )
    return UUID(str(row["id"]))


def seed(connection: Connection) -> dict[str, UUID]:
    """Rows of every status and kind that exist before 0006, written as of 0005."""
    alice = user(connection, "mig_alice")
    bob = user(connection, "mig_bob")
    for player, rating in ((alice, 1216), (bob, 1184)):
        connection.execute(
            text(
                "INSERT INTO user_ratings (user_id, speed, rating, wins, losses, draws) "
                "VALUES (:id, 'blitz', :rating, 1, 1, 1)"
            ),
            {"id": player, "rating": rating},
        )
    pair = {"white_user_id": alice, "black_user_id": bob}
    games = {
        "active": game(
            connection,
            status="active",
            result="*",
            termination=None,
            ended=False,
            rated=True,
            **pair,
        ),
        "checkmate": game(connection, rated=True, **pair),
        "resignation": game(
            connection, result="0-1", termination="resignation", rated=True, **pair
        ),
        "timeout": game(connection, termination="timeout", **pair),
        "agreement": game(connection, result="1/2-1/2", termination="agreement", **pair),
        "drawn_timeout": game(connection, result="1/2-1/2", termination="timeout", **pair),
        "stalemate": game(connection, result="1/2-1/2", termination="stalemate", **pair),
        "aborted": game(connection, status="aborted", result="*", termination="aborted", **pair),
        "computer_active": game(
            connection,
            kind="computer",
            status="active",
            result="*",
            termination=None,
            ended=False,
            ai_level=2,
            white_user_id=alice,
        ),
        "computer_finished": game(
            connection,
            kind="computer",
            result="0-1",
            termination="checkmate",
            ai_level=3,
            black_user_id=bob,
        ),
    }
    for name in ("active", "checkmate", "computer_active"):
        connection.execute(
            text(
                "INSERT INTO moves (game_id, ply, client_request_id, uci, san, fen_after, "
                "white_remaining_ms, black_remaining_ms) VALUES (:game, 1, :request, 'e2e4', "
                "'e4', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', "
                "170000, 180000)"
            ),
            {"game": games[name], "request": uuid4()},
        )
    for name, white_after, black_after in (("checkmate", 1216, 1184), ("resignation", 1200, 1200)):
        for player, after in ((alice, white_after), (bob, black_after)):
            connection.execute(
                text(
                    "INSERT INTO rating_changes (game_id, user_id, speed, rating_before, "
                    "rating_after) VALUES (:game, :user, 'blitz', 1200, :after)"
                ),
                {"game": games[name], "user": player, "after": after},
            )
    connection.execute(
        text(
            "INSERT INTO imported_games (id, owner_id, headers, initial_fen, moves, result, "
            "ply_count, pgn) VALUES (:id, :owner, CAST(:headers AS jsonb), "
            "'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', "
            "CAST(:moves AS jsonb), '*', 1, '1. e4 *')"
        ),
        {
            "id": uuid4(),
            "owner": alice,
            "headers": json.dumps({"Event": "Casual"}),
            "moves": json.dumps([{"uci": "e2e4", "san": "e4"}]),
        },
    )
    return {"alice": alice, "bob": bob, **games}


def rows(engine: Engine) -> dict[str, list[dict[str, Any]]]:
    """Every pre-0006 row of every pre-0006 table, without the columns 0006 adds."""
    snapshot: dict[str, list[dict[str, Any]]] = {}
    with engine.connect() as connection:
        for table in OLD_TABLES:
            values = connection.execute(
                text(f"SELECT to_jsonb(t) FROM {table} AS t ORDER BY to_jsonb(t)::text")
            ).scalars()
            snapshot[table] = [
                {key: value for key, value in row.items() if key not in NEW_GAME_COLUMNS}
                for row in values
            ]
    return snapshot


def schema(engine: Engine) -> dict[str, object]:
    """Columns, constraints and indexes of the public schema, independent of attnum."""
    with engine.connect() as connection:
        columns = connection.execute(
            text(
                "SELECT table_name, column_name, data_type, character_maximum_length, "
                "is_nullable, column_default, is_identity FROM information_schema.columns "
                "WHERE table_schema = 'public' ORDER BY table_name, column_name"
            )
        ).all()
        constraints = connection.execute(
            text(
                "SELECT c.conrelid::regclass::text, c.conname, pg_get_constraintdef(c.oid) "
                "FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace "
                "WHERE n.nspname = 'public' ORDER BY 1, 2"
            )
        ).all()
        indexes = connection.execute(
            text(
                "SELECT tablename, indexname, indexdef FROM pg_indexes "
                "WHERE schemaname = 'public' ORDER BY 1, 2"
            )
        ).all()
    return {
        "columns": [tuple(row) for row in columns],
        "constraints": [tuple(row) for row in constraints],
        "indexes": [tuple(row) for row in indexes],
    }


def tables(engine: Engine) -> set[str]:
    with engine.connect() as connection:
        return set(
            connection.execute(
                text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
            ).scalars()
        )


def game_columns(engine: Engine) -> set[str]:
    with engine.connect() as connection:
        return set(
            connection.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = 'public' AND table_name = 'games'"
                )
            ).scalars()
        )


def test_round_trip_keeps_existing_rows_and_drops_new_ones(engine: Engine) -> None:
    alembic("downgrade", "0005")
    assert revision(engine) == "0005"
    schema_0005 = schema(engine)
    with engine.begin() as connection:
        ids = seed(connection)
    before = rows(engine)
    assert len(before["games"]) == 10

    alembic("upgrade", "0006")
    assert revision(engine) == "0006"
    schema_0006 = schema(engine)
    assert rows(engine) == before
    with engine.connect() as connection:
        defaults = connection.execute(
            text(
                "SELECT count(*) FROM games WHERE activity_version = 0 AND watch_key_hash IS NULL "
                "AND draw_offer_from IS NULL AND white_gone_at IS NULL AND black_gone_at IS NULL "
                "AND rematch_offer_from IS NULL AND rematch_game_id IS NULL"
            )
        ).scalar_one()
    assert defaults == 10

    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE games SET activity_version = 4, watch_key_hash = repeat('f', 64), "
                "draw_offer_from = 'b', white_gone_at = now() WHERE id = :id"
            ),
            {"id": ids["active"]},
        )
        connection.execute(
            text(
                "UPDATE games SET rematch_offer_from = 'w', rematch_game_id = :rematch, "
                "black_gone_at = now() WHERE id = :id"
            ),
            {"id": ids["checkmate"], "rematch": ids["active"]},
        )
        for body in ("good game", "x" * 200):
            connection.execute(
                text(
                    "INSERT INTO game_messages (game_id, user_id, request_id, body) "
                    "VALUES (:game, :user, :request, :body)"
                ),
                {"game": ids["active"], "user": ids["alice"], "request": uuid4(), "body": body},
            )
        for player in (ids["alice"], ids["bob"]):
            connection.execute(
                text(
                    "INSERT INTO game_presence (connection_id, game_id, user_id, last_seen) "
                    "VALUES (:id, :game, :user, now())"
                ),
                {"id": uuid4(), "game": ids["active"], "user": player},
            )

    alembic("downgrade", "0005")
    assert revision(engine) == "0005"
    assert not tables(engine) & set(NEW_TABLES)
    assert not game_columns(engine) & NEW_GAME_COLUMNS
    assert schema(engine) == schema_0005
    assert rows(engine) == before

    alembic("upgrade", "0006")
    assert revision(engine) == "0006"
    assert schema(engine) == schema_0006
    assert rows(engine) == before
    with engine.connect() as connection:
        for table in NEW_TABLES:
            assert connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one() == 0
        assert (
            connection.execute(
                text(
                    "SELECT count(*) FROM games WHERE activity_version <> 0 "
                    "OR watch_key_hash IS NOT NULL OR draw_offer_from IS NOT NULL "
                    "OR white_gone_at IS NOT NULL OR black_gone_at IS NOT NULL "
                    "OR rematch_offer_from IS NOT NULL OR rematch_game_id IS NOT NULL"
                )
            ).scalar_one()
            == 0
        )


def test_downgrade_maps_abandoned_to_old_terminations(engine: Engine) -> None:
    with engine.begin() as connection:
        alice = user(connection, "mig_carol")
        bob = user(connection, "mig_dave")
        pair = {"white_user_id": alice, "black_user_id": bob}
        white_wins = game(connection, termination="abandoned", **pair)
        black_wins = game(connection, result="0-1", termination="abandoned", **pair)
        drawn = game(connection, result="1/2-1/2", termination="abandoned", **pair)
        untouched = game(connection, result="0-1", termination="timeout", **pair)

    alembic("downgrade", "0005")
    with engine.connect() as connection:
        results = {
            row.id: (row.result, row.termination)
            for row in connection.execute(text("SELECT id, result, termination FROM games"))
        }
    assert results == {
        white_wins: ("1-0", "resignation"),
        black_wins: ("0-1", "resignation"),
        drawn: ("1/2-1/2", "timeout"),
        untouched: ("0-1", "timeout"),
    }


def constraint_definitions(connection: Connection, schema_name: str) -> dict[tuple[str, str], str]:
    # With only the inspected schema on the search path, pg_get_constraintdef leaves
    # names unqualified, so both schemas print identical text for identical constraints.
    connection.execute(text(f"SET LOCAL search_path TO {schema_name}"))
    found = connection.execute(
        text(
            "SELECT cls.relname, c.conname, pg_get_constraintdef(c.oid) FROM pg_constraint c "
            "JOIN pg_class cls ON cls.oid = c.conrelid "
            "JOIN pg_namespace n ON n.oid = c.connamespace "
            "WHERE n.nspname = :schema AND c.contype IN ('c', 'f')"
        ),
        {"schema": schema_name},
    ).all()
    return {(table, name): definition for table, name, definition in found}


def test_constraints_match_the_models(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.execute(text(f"DROP SCHEMA IF EXISTS {SCRATCH} CASCADE"))
        connection.execute(text(f"CREATE SCHEMA {SCRATCH}"))
    try:
        with engine.begin() as connection:
            scratch = connection.execution_options(schema_translate_map={None: SCRATCH})
            Base.metadata.create_all(scratch)
        with engine.begin() as connection:
            migrated = constraint_definitions(connection, "public")
            modelled = constraint_definitions(connection, SCRATCH)
    finally:
        with engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA IF EXISTS {SCRATCH} CASCADE"))

    for key in CHANGED_CHECKS:
        assert key in migrated, key
        assert migrated[key] == modelled[key], key
    # Beyond the named ones, every CHECK and FOREIGN KEY on the tables 0006 touches.
    for key, definition in modelled.items():
        if key[0] in ("games", *NEW_TABLES):
            assert migrated.get(key) == definition, key


def test_new_constraints_behave(engine: Engine) -> None:
    with engine.connect() as connection, connection.begin() as transaction:
        alice = user(connection, "mig_erin")
        bob = user(connection, "mig_frank")
        pair = {"white_user_id": alice, "black_user_id": bob}
        active = game(
            connection, status="active", result="*", termination=None, ended=False, **pair
        )
        finished = game(connection, **pair)

        def rejected(statement: str, **params: Any) -> None:
            savepoint = connection.begin_nested()
            with pytest.raises(IntegrityError, match="violates check constraint"):
                connection.execute(text(statement), params)
            savepoint.rollback()

        connection.execute(
            text("UPDATE games SET draw_offer_from = 'w' WHERE id = :id"), {"id": active}
        )
        rejected("UPDATE games SET draw_offer_from = 'w' WHERE id = :id", id=finished)
        rejected("UPDATE games SET draw_offer_from = 'x' WHERE id = :id", id=active)
        rejected(
            "UPDATE games SET status = 'finished', result = '1-0', termination = 'resignation', "
            "ended_at = now() + interval '1 minute' WHERE id = :id",
            id=active,
        )
        rejected("UPDATE games SET rematch_offer_from = 'x' WHERE id = :id", id=finished)
        rejected("UPDATE games SET activity_version = -1 WHERE id = :id", id=active)

        message = (
            "INSERT INTO game_messages (game_id, user_id, request_id, body) "
            "VALUES (:game, :user, :request, :body)"
        )
        for body in ("", "x" * 201):
            rejected(message, game=active, user=alice, request=uuid4(), body=body)
        for body in ("x", "♞" * 200):
            connection.execute(
                text(message), {"game": active, "user": alice, "request": uuid4(), "body": body}
            )

        for result in ("1-0", "0-1", "1/2-1/2"):
            game(connection, result=result, termination="abandoned", **pair)
        rejected(
            "UPDATE games SET status = 'aborted', result = '*', termination = 'abandoned' "
            "WHERE id = :id",
            id=finished,
        )

        rematch = game(
            connection,
            status="active",
            result="*",
            termination=None,
            ended=False,
            white_user_id=bob,
            black_user_id=alice,
        )
        connection.execute(
            text("UPDATE games SET rematch_game_id = :rematch WHERE id = :id"),
            {"rematch": rematch, "id": finished},
        )
        connection.execute(text("DELETE FROM games WHERE id = :id"), {"id": rematch})
        assert (
            connection.execute(
                text("SELECT rematch_game_id FROM games WHERE id = :id"), {"id": finished}
            ).scalar_one()
            is None
        )
        transaction.rollback()
