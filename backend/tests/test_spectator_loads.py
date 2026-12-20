"""Spectators woken together share one in-flight state load (api.watch.shared_public_state)."""

import asyncio
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import pytest

from app.api import watch
from app.db.session import Database


@pytest.fixture
def loads(monkeypatch: pytest.MonkeyPatch) -> tuple[list[int], asyncio.Event]:
    started: list[int] = []
    release = asyncio.Event()

    async def load(_: Any, __: Any) -> tuple[str, dict[str, Any]]:
        started.append(1)
        number = len(started)
        await release.wait()
        return "hash", {"version": number}

    monkeypatch.setattr(watch, "_load_public_state", load)
    return started, release


async def test_concurrent_spectators_share_one_load_and_nothing_is_kept(
    loads: tuple[list[int], asyncio.Event],
) -> None:
    started, release = loads
    database = cast(Database, SimpleNamespace(spectator_loads={}))
    game_id = uuid4()
    waiters = [
        asyncio.create_task(watch.shared_public_state(database, game_id, (3, 1))) for _ in range(5)
    ]
    await asyncio.sleep(0)
    # Newer counters never join a load that may predate them.
    newer = asyncio.create_task(watch.shared_public_state(database, game_id, (4, 1)))
    await asyncio.sleep(0)
    waiters[0].cancel()  # a spectator leaving mid-load does not cancel it for the rest
    release.set()
    results = await asyncio.gather(*waiters[1:])
    assert results == [("hash", {"version": 1})] * 4
    assert await newer == ("hash", {"version": 2})
    assert len(started) == 2
    assert database.spectator_loads == {}
    # Finished loads are never reused.
    assert await watch.shared_public_state(database, game_id, (4, 1)) == ("hash", {"version": 3})


async def test_a_failed_load_reaches_every_waiter(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fail(_: Any, __: Any) -> None:
        await asyncio.sleep(0)
        raise RuntimeError("database down")

    monkeypatch.setattr(watch, "_load_public_state", fail)
    database = cast(Database, SimpleNamespace(spectator_loads={}))
    game_id = uuid4()
    outcomes = await asyncio.gather(
        *(watch.shared_public_state(database, game_id, (0, 0)) for _ in range(3)),
        return_exceptions=True,
    )
    assert [str(outcome) for outcome in outcomes] == ["database down"] * 3
    assert database.spectator_loads == {}
