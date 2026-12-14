import asyncio
from dataclasses import FrozenInstanceError, replace
from unittest.mock import AsyncMock, Mock, call
from uuid import uuid4

import pytest

from app.chess import Position
from app.db.models import START_FEN, Game, GameKind, GameStatus
from app.services.computer import ComputerPlayer, ComputerTurn, computer_turn


@pytest.mark.parametrize("human", ["w", "b"])
def test_only_the_computers_active_turn_produces_an_immutable_job(human: str) -> None:
    game = Game(
        id=uuid4(),
        current_fen=START_FEN,
        version=0,
        status=GameStatus.ACTIVE,
        kind=GameKind.COMPUTER,
        ai_level=2,
        white_user_id=uuid4() if human == "w" else None,
        black_user_id=uuid4() if human == "b" else None,
    )
    if human == "w":
        assert computer_turn(game) is None
        game.current_fen = Position.start().play("e2e4").fen()
        game.version += 1
    turn = computer_turn(game)
    assert turn == ComputerTurn(game.id, game.version, game.current_fen, 2)
    with pytest.raises(FrozenInstanceError):
        turn.level = 1  # type: ignore[misc]
    game.status = GameStatus.FINISHED
    assert computer_turn(game) is None
    game.status = GameStatus.ACTIVE
    game.current_fen = (
        Position.from_fen(game.current_fen).play("e7e5" if human == "w" else "e2e4").fen()
    )
    game.version += 1
    assert computer_turn(game) is None
    assert turn.version == game.version - 1 and turn.fen != game.current_fen


def test_multiplayer_has_no_computer_turn() -> None:
    game = Game(
        kind=GameKind.MULTIPLAYER,
        status=GameStatus.ACTIVE,
        white_user_id=uuid4(),
        black_user_id=uuid4(),
        current_fen=START_FEN,
    )
    assert computer_turn(game) is None


async def test_pending_cap_deduplication_and_graceful_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = ComputerPlayer(Mock(), Mock(), max_pending=2)
    first, second, overflow = (ComputerTurn(uuid4(), 0, START_FEN, 1) for _ in range(3))
    started, release = asyncio.Event(), asyncio.Event()
    commit = AsyncMock(return_value=True)

    async def blocked(turn: ComputerTurn) -> str:
        started.set()
        await release.wait()
        return "e2e4"

    monkeypatch.setattr(worker, "search", blocked)
    monkeypatch.setattr(worker, "commit", commit)
    try:
        assert worker.schedule(first)
        assert not worker.schedule(replace(first, version=1))
        assert worker.schedule(second)
        assert not worker.schedule(overflow)  # Already full before any task can run.
        await asyncio.wait_for(started.wait(), 2)
        assert not worker.schedule(first)
        assert not worker.schedule(overflow)
    finally:
        release.set()
        await asyncio.wait_for(worker.close(), 3)
    assert commit.await_count == 2
    commit.assert_has_awaits([call(first, "e2e4"), call(second, "e2e4")], any_order=True)
    assert not worker.schedule(overflow)


@pytest.mark.parametrize("failure", [None, RuntimeError("search failed")])
async def test_failed_job_frees_slot_and_game_for_retry(
    monkeypatch: pytest.MonkeyPatch, failure: Exception | None
) -> None:
    worker = ComputerPlayer(Mock(), Mock(), max_pending=1)
    turn = ComputerTurn(uuid4(), 0, START_FEN, 1)
    search = AsyncMock(side_effect=[failure, "d2d4"])
    commit = AsyncMock(return_value=True)
    monkeypatch.setattr(worker, "search", search)
    monkeypatch.setattr(worker, "commit", commit)
    try:
        assert worker.schedule(turn)
        async with asyncio.timeout(2):
            while not worker.schedule(turn):
                await asyncio.sleep(0)
    finally:
        await asyncio.wait_for(worker.close(), 3)
    assert search.await_count == 2
    commit.assert_awaited_once_with(turn, "d2d4")
