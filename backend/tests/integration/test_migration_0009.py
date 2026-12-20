"""Round trip of migration 0009 (drop the duplicate rating_changes index).

See test_migration_0006 for the helpers."""

from sqlalchemy import Engine, text

from tests.integration.test_migration_0006 import alembic, revision, rows, schema, seed
from tests.integration.test_migration_0006 import engine as engine  # noqa: F401 -- fixture

DROPPED = "ix_rating_changes_user_id"
KEPT = "ix_rating_changes_user_speed_created"


def index_names(state: dict[str, object]) -> set[str]:
    return {name for _, name, _ in state["indexes"]}  # type: ignore[attr-defined]


def user_id_lookup_index(engine: Engine) -> str:
    """The index PostgreSQL picks for a rating_changes lookup by user_id alone."""
    with engine.connect() as connection, connection.begin():
        connection.execute(text("SET LOCAL enable_seqscan = off"))
        plan = connection.execute(
            text(
                "EXPLAIN SELECT max(rating_after) FROM rating_changes "
                "WHERE user_id = (SELECT id FROM users WHERE username = 'mig_alice')"
            )
        ).scalars()
        return str(next(line for line in plan if "Index" in line and "rating_changes" in line))


def test_round_trip_keeps_rows_and_user_id_lookups_stay_indexed(
    engine: Engine,  # noqa: F811
) -> None:
    alembic("downgrade", "0008")
    with engine.begin() as connection:
        seed(connection)
    schema_0008 = schema(engine)
    before = rows(engine)
    assert before["rating_changes"]
    assert {DROPPED, KEPT} <= index_names(schema_0008)

    alembic("upgrade", "0009")
    assert revision(engine) == "0009"
    schema_0009 = schema(engine)
    assert index_names(schema_0008) - index_names(schema_0009) == {DROPPED}
    assert {k: v for k, v in schema_0009.items() if k != "indexes"} == {
        k: v for k, v in schema_0008.items() if k != "indexes"
    }
    assert rows(engine) == before
    assert KEPT in user_id_lookup_index(engine)

    alembic("downgrade", "0008")
    assert schema(engine) == schema_0008
    assert rows(engine) == before
    alembic("upgrade", "0009")
    assert schema(engine) == schema_0009
