"""One game_presence row per player socket; drives presence and the rated forfeit.

Join and leave lock the game row first (the same order as moves), so a player's
last tab closing and another tab opening cannot both miss each other's row.
"""

import asyncio
import logging
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Game, GameKind, GamePresence
from app.db.session import Database
from app.services.clocks import PRESENCE_WINDOW, database_now
from app.services.games import color_of, locked_game
from app.services.notifications import GameNotifications, notify_transaction

REFRESH_SECONDS = 10
logger = logging.getLogger(__name__)


async def _others_live(session: AsyncSession, game: Game, user_id: UUID) -> bool:
    count = await session.scalar(
        select(func.count())
        .select_from(GamePresence)
        .where(
            GamePresence.game_id == game.id,
            GamePresence.user_id == user_id,
            GamePresence.last_seen > func.clock_timestamp() - PRESENCE_WINDOW,
        )
    )
    return bool(count)


def _set_gone(game: Game, user_id: UUID, value: object) -> bool:
    column = "white_gone_at" if color_of(game, user_id) == "w" else "black_gone_at"
    if getattr(game, column) == value:
        return False
    setattr(game, column, value)
    return True


async def _bump(session: AsyncSession, game: Game) -> None:
    game.activity_version += 1
    await session.flush()
    await notify_transaction(session, game.id)


async def join(
    database: Database, notifications: GameNotifications, game_id: UUID, user_id: UUID
) -> UUID | None:
    """Register a player socket. Computer games keep no presence."""
    async with database.sessions() as session:
        async with session.begin():
            game = await locked_game(session, game_id, user_id, write=True)
            if game.kind != GameKind.MULTIPLAYER:
                return None
            # Coming online (no other live tab) reaches the opponent now rather than at
            # their next heartbeat, even when gone_at was already clear.
            came_online = not await _others_live(session, game, user_id)
            connection_id = uuid4()
            session.add(
                GamePresence(
                    connection_id=connection_id,
                    game_id=game.id,
                    user_id=user_id,
                    last_seen=await database_now(session),
                )
            )
            changed = _set_gone(game, user_id, None) or came_online
            if changed:
                await _bump(session, game)
    if changed:
        notifications.notify(game_id)
    return connection_id


async def leave(
    database: Database,
    notifications: GameNotifications,
    game_id: UUID,
    user_id: UUID,
    connection_id: UUID,
) -> None:
    """Drop a socket's row; the user's last live tab marks them gone."""
    async with database.sessions() as session:
        async with session.begin():
            game = await locked_game(session, game_id, user_id, write=True)
            await session.execute(
                delete(GamePresence).where(GamePresence.connection_id == connection_id)
            )
            changed = not await _others_live(session, game, user_id) and _set_gone(
                game, user_id, await database_now(session)
            )
            if changed:
                await _bump(session, game)
    if changed:
        notifications.notify(game_id)


async def keep_alive(database: Database, connection_id: UUID) -> None:
    """Refresh last_seen in transactions that touch only game_presence, never games."""
    while True:
        await asyncio.sleep(REFRESH_SECONDS)
        try:
            async with database.sessions() as session, session.begin():
                await session.execute(
                    update(GamePresence)
                    .where(GamePresence.connection_id == connection_id)
                    .values(last_seen=func.clock_timestamp())
                )
        except SQLAlchemyError:
            logger.warning("Presence refresh failed")
