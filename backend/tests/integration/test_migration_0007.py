"""Round trip of migration 0007 on the dedicated test database (see test_migration_0006)."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError

from app.db.base import Base
from tests.integration.test_migration_0006 import (
    OLD_TABLES,
    SCRATCH,
    alembic,
    constraint_definitions,
    revision,
    schema,
    seed,
    tables,
    user,
)
from tests.integration.test_migration_0006 import engine as engine  # noqa: F401 -- fixture

NEW_INDEX = "ix_rating_changes_user_speed_created"
WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8L" + b"\x00" * 14


def rows(engine: Engine) -> dict[str, list[Any]]:
    """Every row of every table that exists at 0006, users without avatar_key."""
    snapshot: dict[str, list[Any]] = {}
    with engine.connect() as connection:
        for table in (*OLD_TABLES, "game_messages"):
            values = connection.execute(
                text(f"SELECT to_jsonb(t) - 'avatar_key' FROM {table} AS t")
            ).scalars()
            snapshot[table] = sorted(values, key=str)
    return snapshot


def indexes(engine: Engine) -> set[str]:
    with engine.connect() as connection:
        return set(
            connection.execute(
                text("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
            ).scalars()
        )


def add_avatar(engine: Engine, user_id: object, key: str = "0123abcd0123abcd") -> None:
    with engine.begin() as connection:
        connection.execute(
            text("INSERT INTO user_avatars (user_id, content) VALUES (:id, :content)"),
            {"id": user_id, "content": WEBP},
        )
        connection.execute(
            text("UPDATE users SET avatar_key = :key WHERE id = :id"), {"key": key, "id": user_id}
        )


@pytest.fixture
def seeded(engine: Engine) -> Iterator[dict[str, Any]]:  # noqa: F811
    alembic("downgrade", "0006")
    assert revision(engine) == "0006"
    with engine.begin() as connection:
        ids = seed(connection)
    yield ids


def test_round_trip_keeps_rows_and_clears_avatars(
    engine: Engine,  # noqa: F811
    seeded: dict[str, Any],
) -> None:
    schema_0006 = schema(engine)
    assert "user_avatars" not in tables(engine) and NEW_INDEX not in indexes(engine)
    before = rows(engine)
    assert len(before["games"]) == 10

    alembic("upgrade", "0007")
    assert revision(engine) == "0007"
    schema_0007 = schema(engine)
    assert "user_avatars" in tables(engine) and NEW_INDEX in indexes(engine)
    assert rows(engine) == before
    add_avatar(engine, seeded["alice"])
    with engine.connect() as connection:
        content_type, updated = connection.execute(
            text("SELECT content_type, updated_at IS NOT NULL FROM user_avatars")
        ).one()
    assert (content_type, updated) == ("image/webp", True)

    alembic("downgrade", "0006")
    assert revision(engine) == "0006"
    assert schema(engine) == schema_0006
    assert rows(engine) == before
    with engine.connect() as connection:
        keys = connection.execute(text("SELECT count(*) FROM users WHERE avatar_key IS NOT NULL"))
        assert keys.scalar_one() == 0

    alembic("upgrade", "0007")
    assert schema(engine) == schema_0007
    assert rows(engine) == before
    with engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM user_avatars")).scalar_one() == 0


def test_avatar_constraints_match_the_models_and_behave(engine: Engine) -> None:  # noqa: F811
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
    for key in (
        ("user_avatars", "ck_user_avatars_content_size"),
        ("user_avatars", "fk_user_avatars_user_id_users"),
    ):
        assert migrated[key] == modelled[key], key

    with engine.connect() as connection, connection.begin() as transaction:
        owner = user(connection, "mig_avatar")
        insert = text("INSERT INTO user_avatars (user_id, content) VALUES (:id, :content)")
        savepoint = connection.begin_nested()
        with pytest.raises(IntegrityError, match="violates check constraint"):
            connection.execute(insert, {"id": owner, "content": b"\0" * 262_145})
        savepoint.rollback()
        connection.execute(insert, {"id": owner, "content": b"\0" * 262_144})
        connection.execute(text("DELETE FROM users WHERE id = :id"), {"id": owner})
        assert connection.execute(text("SELECT count(*) FROM user_avatars")).scalar_one() == 0
        transaction.rollback()
