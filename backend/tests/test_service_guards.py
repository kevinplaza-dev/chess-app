"""Defensive branches that the HTTP tests cannot reach: bad hashes, stale CSRF tokens,
and invariants that refuse to write a half-settled game."""

import asyncio
import time
from types import SimpleNamespace
from typing import Any, cast

import bcrypt
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Game, GameStatus
from app.db.session import Database
from app.services import clocks
from app.services.clocks import database_now
from app.services.ratings import settle_ratings
from app.services.security import AuthError, Security
from tests.helpers import make_settings


@pytest.fixture
def security() -> Security:
    return Security(make_settings())


@pytest.mark.parametrize("encoded", ["", "not-a-bcrypt-hash", "$2b$04$" + "x" * 53, "é" * 60])
async def test_unusable_password_hashes_never_verify(security: Security, encoded: str) -> None:
    assert await security.verify_password("Long-password-123", encoded) is False


async def test_a_real_hash_still_verifies(security: Security) -> None:
    encoded = bcrypt.hashpw(b"Long-password-123", bcrypt.gensalt(rounds=4)).decode()
    assert await security.verify_password("Long-password-123", encoded) is True
    assert await security.verify_password("Long-password-124", encoded) is False


async def test_password_checks_run_one_at_a_time(
    security: Security, monkeypatch: pytest.MonkeyPatch
) -> None:
    running = 0
    overlaps = []

    def slow_check(*_: bytes) -> bool:
        nonlocal running
        running += 1
        overlaps.append(running)
        time.sleep(0.05)
        running -= 1
        return True

    monkeypatch.setattr(bcrypt, "checkpw", slow_check)
    await asyncio.gather(*(security.verify_password("x", "y") for _ in range(3)))
    assert overlaps == [1, 1, 1]


@pytest.mark.parametrize("age", [3601, -60])
def test_csrf_tokens_expire_and_cannot_come_from_the_future(
    security: Security, monkeypatch: pytest.MonkeyPatch, age: int
) -> None:
    token = security.csrf_token("refresh-token")
    security.verify_csrf(token, "refresh-token")
    issued = time.time()
    monkeypatch.setattr(time, "time", lambda: issued + age)
    with pytest.raises(AuthError) as refused:
        security.verify_csrf(token, "refresh-token")
    assert refused.value.status == 403


def test_csrf_tokens_are_bound_to_the_refresh_cookie(security: Security) -> None:
    token = security.csrf_token("refresh-token")
    with pytest.raises(AuthError):
        security.verify_csrf(token, "another-refresh-token")


class ClockSession:
    def __init__(self, value: object) -> None:
        self.value = value

    async def scalar(self, statement: object) -> object:
        return self.value


async def test_database_clock_must_return_a_timestamp() -> None:
    with pytest.raises(RuntimeError, match="Database clock unavailable"):
        await database_now(cast(AsyncSession, ClockSession(None)))


def game(**fields: Any) -> Game:
    defaults = {
        "rated": True,
        "status": GameStatus.FINISHED,
        "white_user_id": None,
        "black_user_id": None,
    }
    return cast(Game, SimpleNamespace(**(defaults | fields)))


@pytest.mark.parametrize(
    "fields", [{"rated": False}, {"status": GameStatus.ACTIVE}, {"status": GameStatus.ABORTED}]
)
async def test_only_finished_rated_games_settle(fields: dict[str, Any]) -> None:
    # Returns before touching the session at all.
    await settle_ratings(cast(AsyncSession, None), game(**fields))


async def test_a_rated_game_without_both_players_refuses_to_settle() -> None:
    with pytest.raises(RuntimeError, match="missing a player"):
        await settle_ratings(cast(AsyncSession, None), game())


async def test_clock_worker_survives_an_unexpected_sweep_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A bug in one sweep must not end the task: flags and forfeits would stop for good
    while /health/ready still answers 200. The same error again logs no second traceback."""
    calls: list[int] = []
    sleep = asyncio.sleep

    async def sweep(*_: object) -> None:
        calls.append(1)
        if len(calls) <= 2:
            raise ValueError("bad FEN")

    async def no_wait(_: float) -> None:
        await sleep(0)

    monkeypatch.setattr(clocks, "sweep_once", sweep)
    monkeypatch.setattr(clocks.asyncio, "sleep", no_wait)
    task = asyncio.create_task(clocks.clock_worker(cast(Database, None)))
    async with asyncio.timeout(5):
        while len(calls) < 4:
            await sleep(0)
    assert not task.done()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert "Clock sweep failed" in caplog.text
    assert caplog.text.count("Traceback") == 1
    assert "Clock sweep failed again: ValueError('bad FEN')" in caplog.text
