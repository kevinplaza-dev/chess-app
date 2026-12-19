"""The LISTEN side of cross-process game notifications, against the real test database."""

import asyncio
import logging
from uuid import uuid4

import psycopg
import pytest

from app.services import notifications as notifications_module
from app.services.notifications import GameNotifications, psycopg_dsn
from tests.integration.helpers import cancel


async def listener_pid(connection: psycopg.AsyncConnection[tuple[int]], not_pid: int = 0) -> int:
    """Wait (bounded) until a listener session other than not_pid is connected and listening."""
    async with asyncio.timeout(10):
        while True:
            cursor = await connection.execute(
                "SELECT pid FROM pg_stat_activity WHERE query = 'LISTEN chess_games' "
                "AND datname = current_database() AND pid <> %s",
                (not_pid,),
            )
            row = await cursor.fetchone()
            if row is not None:
                return row[0]
            await asyncio.sleep(0.05)


async def test_listener_skips_bad_payloads_and_resyncs_after_reconnecting(
    test_database_url: str, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notifications_module, "RECONNECT_SECONDS", 0)
    notifications = GameNotifications()
    game_id = uuid4()
    changed = notifications.subscribe(game_id)
    task = asyncio.create_task(notifications.listen(test_database_url))
    try:
        async with await psycopg.AsyncConnection.connect(
            psycopg_dsn(test_database_url), autocommit=True
        ) as connection:
            pid = await listener_pid(connection)
            for payload in ("not-a-uuid", "", str(uuid4()), str(game_id)):
                await connection.execute("SELECT pg_notify('chess_games', %s)", (payload,))
            # Delivery is in order, so the event proves the bad payloads were skipped.
            await asyncio.wait_for(changed.wait(), 5)
            assert not task.done()

            changed.clear()
            with caplog.at_level(logging.WARNING, "app.services.notifications"):
                await connection.execute("SELECT pg_terminate_backend(%s)", (pid,))
                await listener_pid(connection, not_pid=pid)
                # Notifications sent while the listener was down are lost, so it wakes
                # every subscriber once it is back, without any NOTIFY.
                await asyncio.wait_for(changed.wait(), 5)
            assert "reconnecting" in caplog.text
            assert not task.done()
    finally:
        await cancel(task)
    notifications.unsubscribe(game_id, changed)
    assert notifications.subscribers == {}
