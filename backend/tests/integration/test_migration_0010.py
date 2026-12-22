"""Migration 0010 renames the one offensive test account and nothing else.

See test_migration_0006 for the helpers."""

from sqlalchemy import Engine, text

from tests.integration.test_migration_0006 import alembic, rows, seed
from tests.integration.test_migration_0006 import engine as engine  # noqa: F401 -- fixture


def test_renames_only_the_offensive_account(engine: Engine) -> None:  # noqa: F811
    alembic("downgrade", "0009")
    with engine.begin() as connection:
        seed(connection)
        user_id = connection.execute(
            text(
                "UPDATE users SET username = 'nigger' WHERE username = 'mig_alice' "
                "RETURNING replace(id::text, '-', '')"
            )
        ).scalar_one()
    before = rows(engine)

    alembic("upgrade", "0010")
    renamed = f"player_{user_id[:8]}"
    with engine.begin() as connection:
        # Put the old name back: every other column and row must be unchanged.
        changed = connection.execute(
            text("UPDATE users SET username = 'nigger' WHERE username = :name"), {"name": renamed}
        )
        assert changed.rowcount == 1
    assert rows(engine) == before
