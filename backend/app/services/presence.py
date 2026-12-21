"""One game_presence row per player socket; drives presence and the rated forfeit.

Join and leave lock the game row first (the same order as moves), so a player's
last tab closing and another tab opening cannot both miss each other's row.
"""

import asyncio
import logging
from datetime import timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, func, update
from sqlalchemy.exc import SQLAlchemyError

from app.db.models import Game, GameKind, GamePresence
from app.db.session import Database
from app.services.clocks import database_now
from app.services.games import color_of, is_present, locked_game, touch_activity
from app.services.notifications import GameNotifications

REFRESH_SECONDS = 10
logger = logging.getLogger(__name__)


def _set_gone(game: Game, user_id: UUID, value: object) -> bool:
    column = "white_gone_at" if color_of(game, user_id) == "w" else "black_gone_at"
    if getattr(game, column) == value:
        return False
    setattr(game, column, value)
    return True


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
            came_online = not await is_present(session, game, user_id)
            now = await database_now(session)
            opponent_id = (
                game.black_user_id if user_id == game.white_user_id else game.white_user_id
            )
            if (
                came_online
                and opponent_id is not None
                and not await is_present(session, game, opponent_id)
            ):
                # The grace runs only while someone waits, so keep just the part served
                # before this player left too. Otherwise the first player back from a
                # shared outage wins at once.
                mine, theirs = game.black_gone_at, game.white_gone_at
                if user_id == game.white_user_id:
                    mine, theirs = theirs, mine
                served = max(mine - theirs, timedelta()) if mine and theirs else timedelta()
                _set_gone(game, opponent_id, now - served)
            connection_id = uuid4()
            session.add(
                GamePresence(
                    connection_id=connection_id,
                    game_id=game.id,
                    user_id=user_id,
                    last_seen=now,
                )
            )
            changed = _set_gone(game, user_id, None) or came_online
            if changed:
                await touch_activity(session, game)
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
            changed = not await is_present(session, game, user_id) and _set_gone(
                game, user_id, await database_now(session)
            )
            if changed:
                await touch_activity(session, game)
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
