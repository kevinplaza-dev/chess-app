import asyncio
import os
import time
from dataclasses import FrozenInstanceError, replace
from unittest.mock import AsyncMock, Mock, call
from uuid import uuid4

import pytest

from app.chess import Position
from app.db.models import START_FEN, Game, GameKind, GameStatus
from app.services import computer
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
    turn_user = game.white_user_id or game.black_user_id
    if human == "w":
        assert computer_turn(game) is None
        game.current_fen = Position.start().play("e2e4").fen()
        game.version += 1
    turn = computer_turn(game)
    assert turn == ComputerTurn(game.id, game.version, game.current_fen, 2, turn_user)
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
    first, second, overflow = (ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4()) for _ in range(3))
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
    turn = ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4())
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


def stuck_search(fen: str, level: int) -> str:
    # Module level so the spawn worker can unpickle it.
    time.sleep(60)
    return "e2e4"


async def test_stuck_search_frees_slot_and_replaces_pool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = ComputerPlayer(Mock(), Mock(), max_pending=1, search_timeout=3)
    turn = ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4())
    commit = AsyncMock(return_value=True)
    monkeypatch.setattr(worker, "commit", commit)
    monkeypatch.setattr(computer, "choose_move", stuck_search)
    try:
        assert worker.schedule(turn)
        await asyncio.sleep(0)
        stuck_pool = worker._pool
        assert stuck_pool is not None
        async with asyncio.timeout(10):
            while turn.game_id in worker._pending:
                await asyncio.sleep(0.05)
        # The slot is free, the late result is discarded and no worker survives.
        commit.assert_not_awaited()
        assert worker._pool is None
        assert stuck_pool._processes is None or not any(
            process.is_alive() for process in stuck_pool._processes.values()
        )
        # The next attempt gets a fresh pool and a real move.
        monkeypatch.undo()
        monkeypatch.setattr(worker, "commit", commit)
        assert worker.schedule(turn)
        async with asyncio.timeout(20):
            while turn.game_id in worker._pending:
                await asyncio.sleep(0.05)
        assert worker._pool is not None and worker._pool is not stuck_pool
        (_, uci), _ = commit.await_args
        assert uci in {move.uci() for move in Position.start().legal_moves()}
    finally:
        await asyncio.wait_for(worker.close(), 5)
    assert worker._pool is None


def slow_search(fen: str, level: int) -> str:
    time.sleep(1.5)
    return "e2e4"


async def test_queued_turns_outlast_the_search_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    # The timeout is for one search. Charging queueing to it killed the shared worker under load.
    worker = ComputerPlayer(Mock(), Mock(), search_timeout=5)
    monkeypatch.setattr(computer, "choose_move", slow_search)
    turns = (ComputerTurn(uuid4(), 0, START_FEN, 3, uuid4()) for _ in range(5))
    try:
        await asyncio.wait_for(worker.warm(), 20)
        pool = worker._pool
        assert await asyncio.gather(*(worker.search(turn) for turn in turns)) == ["e2e4"] * 5
        assert pool is not None and worker._pool is pool
    finally:
        await asyncio.wait_for(worker.close(), 5)


async def test_a_stuck_search_does_not_take_the_queued_turn_with_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = ComputerPlayer(Mock(), Mock(), search_timeout=5)
    monkeypatch.setattr(computer, "choose_move", stuck_search)
    try:
        stuck = asyncio.create_task(worker.search(ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4())))
        await asyncio.sleep(0.2)
        queued = asyncio.create_task(worker.search(ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4())))
        await asyncio.sleep(0.2)
        monkeypatch.undo()
        with pytest.raises(TimeoutError):
            await stuck
        assert await asyncio.wait_for(queued, 20)
    finally:
        await asyncio.wait_for(worker.close(), 5)


async def test_close_does_not_wait_out_the_search_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = ComputerPlayer(Mock(), Mock())
    monkeypatch.setattr(computer, "CLOSE_TIMEOUT", 0.2)
    monkeypatch.setattr(computer, "choose_move", stuck_search)
    # A running search and a queued one, as when the host stops a busy instance.
    for _ in range(2):
        assert worker.schedule(ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4()))
    await asyncio.sleep(0.5)
    await asyncio.wait_for(worker.close(), 5)
    assert not worker._pending and worker._pool is None


async def test_close_is_bounded_when_a_search_hangs(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = ComputerPlayer(Mock(), Mock(), search_timeout=0.2)
    hung = asyncio.Event()

    async def forever(turn: ComputerTurn) -> str:
        await hung.wait()  # Never set: ignores the search bound like a stuck commit would.
        return "e2e4"

    monkeypatch.setattr(worker, "search", forever)
    turn = ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4())
    assert worker.schedule(turn)
    await asyncio.sleep(0)
    await asyncio.wait_for(worker.close(), 2)
    assert not worker._pending


async def test_one_user_holds_at_most_two_pending_turns(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = ComputerPlayer(Mock(), Mock())
    alice, bob = uuid4(), uuid4()
    first, second, third = (ComputerTurn(uuid4(), 0, START_FEN, 1, alice) for _ in range(3))
    release = asyncio.Event()
    commit = AsyncMock(return_value=True)

    async def blocked(turn: ComputerTurn) -> str:
        await release.wait()
        return "e2e4"

    monkeypatch.setattr(worker, "search", blocked)
    monkeypatch.setattr(worker, "commit", commit)
    try:
        assert worker.schedule(first)
        assert worker.schedule(second)
        assert not worker.schedule(third)  # Free process slots remain; this user's do not.
        assert worker.schedule(ComputerTurn(uuid4(), 0, START_FEN, 1, bob))
        release.set()
        # The waiting game is admitted on a later sync once a slot of its user frees.
        async with asyncio.timeout(2):
            while not worker.schedule(third):
                await asyncio.sleep(0)
    finally:
        await asyncio.wait_for(worker.close(), 3)
    assert commit.await_count == 4


async def test_warm_worker_is_reused_at_low_priority() -> None:
    worker = ComputerPlayer(Mock(), Mock())
    try:
        await asyncio.wait_for(worker.warm(), 20)
        assert worker._pool is not None
        ((pid, process),) = worker._pool._processes.items()
        # The API process must win the CPU, or a search delays every live move.
        niceness = os.getpriority(os.PRIO_PROCESS, 0) + computer.WORKER_NICENESS
        assert os.getpriority(os.PRIO_PROCESS, pid) == min(niceness, 19)
        # Turns, even several at once, use the started process instead of paying for another.
        turns = (ComputerTurn(uuid4(), 0, START_FEN, 1, uuid4()) for _ in range(3))
        assert all(await asyncio.gather(*(worker.search(turn) for turn in turns)))
        assert list(worker._pool._processes) == [pid] and process.is_alive()
    finally:
        await asyncio.wait_for(worker.close(), 5)


async def test_failed_warm_up_is_logged_and_does_not_stop_the_api(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    worker = ComputerPlayer(Mock(), Mock())
    monkeypatch.setattr(worker, "_current_pool", Mock(side_effect=OSError("no processes")))
    await worker.warm()
    assert "Computer worker not warmed (OSError)" in caplog.text
    worker._closed = True  # Shutdown may kill the pool mid-warm-up; that is not a problem.
    caplog.clear()
    await worker.warm()
    assert not caplog.text
