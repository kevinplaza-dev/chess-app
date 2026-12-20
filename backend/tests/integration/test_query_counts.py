"""Guard the per-socket state reload against N+1 queries.

Every committed move wakes every socket in the room, and each one reloads its state
(services.games.snapshot for players, public_state for spectators), so the statement
count of a reload is multiplied by the room size on every move. It must stay constant
however long the game gets. Counts measured in docs/perf/DATABASE_WEBSOCKET.md.
"""

from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app import main
from app.db.session import Database
from app.services.games import locked_game, public_state, snapshot
from tests.integration.helpers import moves, pair, room, user_id

# Moves, database clock, both players' names and ratings, presence (players only).
PLAYER_RELOAD = 4
SPECTATOR_RELOAD = 3


@pytest.fixture(autouse=True)
def no_clock_sweep(monkeypatch: pytest.MonkeyPatch) -> None:
    """The 0.5 s sweep shares the engine and would add its statements to the count."""

    async def idle(*_: object) -> None:
        return None

    monkeypatch.setattr(main, "clock_worker", idle)


def reload_statements(client: TestClient, game_id: str, player: UUID) -> tuple[int, int]:
    database: Database = client.app.state.database  # type: ignore[attr-defined]
    counted: list[str] = []

    def count(*args: Any) -> None:
        counted.append(args[2])

    async def reload() -> tuple[int, int]:
        async with database.sessions() as session, session.begin():
            game = await locked_game(session, UUID(game_id), player)
            event.listen(database.engine.sync_engine, "before_cursor_execute", count)
            try:
                await snapshot(session, game, player, forfeit_grace_seconds=60)
                players = len(counted)
                await public_state(session, game)
                return players, len(counted) - players
            finally:
                event.remove(database.engine.sync_engine, "before_cursor_execute", count)

    assert client.portal is not None
    return client.portal.call(reload)


def test_state_reload_statements_do_not_grow_with_the_game(auth_client: TestClient) -> None:
    game = room(auth_client)
    white = user_id("whiteplayer")
    assert reload_statements(auth_client, game[0], white) == (PLAYER_RELOAD, SPECTATOR_RELOAD)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5"])
    assert reload_statements(auth_client, game[0], white) == (PLAYER_RELOAD, SPECTATOR_RELOAD)
