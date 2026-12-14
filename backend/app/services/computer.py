"""Bounded computer turns. Only the position and difficulty enter the worker."""

import asyncio
import logging
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from multiprocessing import get_context
from uuid import UUID, uuid4

from app.chess import ChessError
from app.chess.search import choose_move
from app.db.models import Game, GameKind, GameStatus
from app.db.session import Database
from app.services.games import play, turn_user_id
from app.services.notifications import GameNotifications

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ComputerTurn:
    game_id: UUID
    version: int
    fen: str
    level: int


def computer_turn(game: Game) -> ComputerTurn | None:
    if (
        game.kind != GameKind.COMPUTER
        or game.status != GameStatus.ACTIVE
        or game.ai_level is None
        or turn_user_id(game) is not None
    ):
        return None
    return ComputerTurn(game.id, game.version, game.current_fen, game.ai_level)


class ComputerPlayer:
    def __init__(
        self, database: Database, notifications: GameNotifications, max_pending: int = 8
    ) -> None:
        self._database = database
        self._notifications = notifications
        self._max_pending = max_pending
        self._pending: dict[UUID, asyncio.Task[None]] = {}
        self._closed = False
        self._pool: ProcessPoolExecutor | None = None
        self._pool_lock = asyncio.Lock()

    def schedule(self, turn: ComputerTurn) -> bool:
        # All admissions run synchronously on this API process's event loop.
        if self._closed or turn.game_id in self._pending or len(self._pending) >= self._max_pending:
            return False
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

    async def search(self, turn: ComputerTurn) -> str | None:
        # Pool construction and submit (which may spawn a process) can block.
        # Release the lock before awaiting the result so both workers can run.
        async with self._pool_lock:
            if self._pool is None:
                self._pool = await asyncio.to_thread(
                    ProcessPoolExecutor, max_workers=2, mp_context=get_context("spawn")
                )
            pool = self._pool
        try:
            future = await asyncio.to_thread(pool.submit, choose_move, turn.fen, turn.level)
            return await asyncio.wrap_future(future)
        except BrokenProcessPool:
            async with self._pool_lock:
                if self._pool is pool:
                    self._pool = None
                    await asyncio.to_thread(pool.shutdown)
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
        await asyncio.gather(*self._pending.values(), return_exceptions=True)
        if self._pool is not None:
            await asyncio.to_thread(self._pool.shutdown)
            self._pool = None
