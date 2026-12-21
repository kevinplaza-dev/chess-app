"""Bounded computer turns. Only the position and difficulty enter the worker."""

import asyncio
import logging
import os
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from multiprocessing import get_context
from uuid import UUID, uuid4

from app.chess import START_FEN, ChessError
from app.chess.search import choose_move
from app.db.models import Game, GameKind, GameStatus
from app.db.session import Database
from app.services.games import play, turn_user_id
from app.services.notifications import GameNotifications

logger = logging.getLogger(__name__)
# For one search, not counting its wait for a worker. Hard thinks for 1.5 s; starting the
# process first takes about 12 s at 0.1 CPU. Anything slower means a stuck worker.
SEARCH_TIMEOUT = 30.0
# How long shutdown waits for replies: hosts kill a container soon after asking it to stop.
CLOSE_TIMEOUT = 5.0
# One worker: the deployed plans have at most one CPU, where a second process
# would only split it, for about 30 MB more.
WORKERS = 1
# Lower priority than the API process, so live moves and requests get the CPU first.
WORKER_NICENESS = 10
# One account with many computer games must not hold most of a process's slots.
USER_MAX_PENDING = 2


def _discard_pool(pool: ProcessPoolExecutor) -> None:
    """Shut a pool down without waiting on its workers, and reap them."""
    # Python 3.12 has no public terminate_workers(), so read the worker table.
    processes = list((pool._processes or {}).values())
    for process in processes:
        process.kill()
    pool.shutdown(wait=False, cancel_futures=True)
    for process in processes:
        process.join(5)


@dataclass(frozen=True)
class ComputerTurn:
    game_id: UUID
    version: int
    fen: str
    level: int
    user_id: UUID


def computer_turn(game: Game) -> ComputerTurn | None:
    if (
        game.kind != GameKind.COMPUTER
        or game.status != GameStatus.ACTIVE
        or game.ai_level is None
        or turn_user_id(game) is not None
    ):
        return None
    user_id = game.white_user_id or game.black_user_id
    assert user_id is not None  # A computer game seats exactly one user.
    return ComputerTurn(game.id, game.version, game.current_fen, game.ai_level, user_id)


class ComputerPlayer:
    def __init__(
        self,
        database: Database,
        notifications: GameNotifications,
        max_pending: int = 8,
        search_timeout: float = SEARCH_TIMEOUT,
    ) -> None:
        self._database = database
        self._notifications = notifications
        self._max_pending = max_pending
        self._search_timeout = search_timeout
        self._pending: dict[UUID, asyncio.Task[None]] = {}
        self._pending_users: dict[UUID, UUID] = {}
        self._closed = False
        self._pool: ProcessPoolExecutor | None = None
        self._free_workers = asyncio.Semaphore(WORKERS)

    def schedule(self, turn: ComputerTurn) -> bool:
        # All admissions run synchronously on this API process's event loop.
        if (
            self._closed
            or turn.game_id in self._pending
            or len(self._pending) >= self._max_pending
            or list(self._pending_users.values()).count(turn.user_id) >= USER_MAX_PENDING
        ):
            return False
        self._pending_users[turn.game_id] = turn.user_id
        self._pending[turn.game_id] = asyncio.create_task(self._run(turn))
        return True

    async def _run(self, turn: ComputerTurn) -> None:
        try:
            uci = await self.search(turn)
            if uci is not None:
                await self.commit(turn, uci)
        except Exception as exc:
            # The next authorized sync can retry from the committed position.
            logger.warning("Computer turn deferred (%s)", type(exc).__name__)
        finally:
            del self._pending[turn.game_id]
            del self._pending_users[turn.game_id]

    def _current_pool(self) -> ProcessPoolExecutor:
        # Construction only builds queues; workers start on submit, which may block.
        if self._pool is None:
            self._pool = ProcessPoolExecutor(
                max_workers=WORKERS,
                mp_context=get_context("spawn"),
                initializer=os.nice,
                initargs=(WORKER_NICENESS,),
            )
        return self._pool

    async def warm(self) -> None:
        """Start the worker before the first game: on 0.1 CPU that takes about ten seconds."""
        try:
            await self._choose(START_FEN, 1)
        except Exception as exc:
            # The first turn starts, or replaces, the pool itself.
            if not self._closed:
                logger.warning("Computer worker not warmed (%s)", type(exc).__name__)

    async def search(self, turn: ComputerTurn) -> str | None:
        return await self._choose(turn.fen, turn.level)

    async def _choose(self, fen: str, level: int) -> str | None:
        # Queue here, not in the pool: a queued turn must neither time out, which would
        # kill the search in progress, nor be lost with a stuck one.
        async with self._free_workers:
            pool = self._current_pool()
            try:
                async with asyncio.timeout(self._search_timeout):
                    future = await asyncio.to_thread(pool.submit, choose_move, fen, level)
                    return await asyncio.wrap_future(future)
            except (BrokenProcessPool, TimeoutError):
                # A stuck worker would keep its process forever, so replace the
                # whole pool. Any late result is never read.
                if self._pool is pool:
                    self._pool = None
                    await asyncio.to_thread(_discard_pool, pool)
                raise

    async def commit(self, turn: ComputerTurn, uci: str) -> bool:
        # Another process may have searched the same turn. Only the first
        # matching result gets to advance the game under the write lock.
        try:
            async with self._database.sessions() as session, session.begin():
                game = await session.get(Game, turn.game_id, with_for_update=True)
                if game is None or computer_turn(game) != turn:
                    return False
                await play(
                    session,
                    game,
                    None,
                    turn.version,
                    uuid4(),
                    uci,
                    cache=self._database.game_engines,
                )
        except ChessError:
            return False
        self._notifications.notify(turn.game_id)
        return True

    async def close(self) -> None:
        self._closed = True
        if self._pending:
            # A turn cut off here is searched again after the restart, on the next sync.
            _, stuck = await asyncio.wait(
                self._pending.values(), timeout=min(self._search_timeout, CLOSE_TIMEOUT)
            )
            for task in stuck:
                task.cancel()
            await asyncio.gather(*stuck, return_exceptions=True)
        if self._pool is not None:
            pool, self._pool = self._pool, None
            await asyncio.to_thread(_discard_pool, pool)
