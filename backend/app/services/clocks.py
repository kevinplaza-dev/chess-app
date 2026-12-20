"""Persistent clocks. Call mutations only while holding the game's write lock."""

import asyncio
import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import TextClause, delete, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.chess import Position
from app.db.models import Game, GameKind, GamePresence, GameStatus, Speed, TimeControl
from app.db.session import Database
from app.services.notifications import GameNotifications, notify_transaction
from app.services.ratings import settle_ratings

# A player socket counts as live while its row was refreshed this recently.
PRESENCE_WINDOW = timedelta(seconds=20)
# A new timed game aborts unless each side makes its first move within this window.
FIRST_MOVE_WINDOW = timedelta(seconds=30)
logger = logging.getLogger(__name__)
# A game whose flag or forfeit fails stays due, so every sweep (twice a second) picks it
# again: log its traceback once per process, then only at debug level.
_failed_games: set[UUID] = set()


def _log_failure(message: str, game_id: UUID) -> None:
    if game_id in _failed_games:
        logger.debug(message, game_id)
    else:
        _failed_games.add(game_id)
        logger.exception(message, game_id)

PRESETS = {
    TimeControl.BULLET_1: (60000, 0, Speed.BULLET),
    TimeControl.BLITZ_3_2: (180000, 2000, Speed.BLITZ),
    TimeControl.BLITZ_5: (300000, 0, Speed.BLITZ),
    TimeControl.RAPID_10: (600000, 0, Speed.RAPID),
    TimeControl.RAPID_15_10: (900000, 10000, Speed.RAPID),
}


def new_timed_game(
    white_id: UUID, black_id: UUID, control: TimeControl, now: datetime, *, rated: bool
) -> Game:
    initial, increment, speed = PRESETS[control]
    return Game(
        kind=GameKind.MULTIPLAYER,
        white_user_id=white_id,
        black_user_id=black_id,
        rated=rated,
        speed=speed,
        initial_time_ms=initial,
        increment_ms=increment,
        white_remaining_ms=initial,
        black_remaining_ms=initial,
        turn_started_at=now,
        first_move_deadline=now + FIRST_MOVE_WINDOW,
    )


def side_to_move(game: Game) -> str:
    return game.current_fen.split()[1]


def opponent_color(color: str) -> str:
    return "b" if color == "w" else "w"


async def database_now(session: AsyncSession) -> datetime:
    value = await session.scalar(select(text("clock_timestamp()")))
    if not isinstance(value, datetime):
        raise RuntimeError("Database clock unavailable")
    return value


def remaining(game: Game, now: datetime) -> tuple[int, int]:
    white, black = game.white_remaining_ms, game.black_remaining_ms
    if (
        game.turn_started_at is not None
        and game.status == GameStatus.ACTIVE
        and game.first_move_deadline is None
    ):
        elapsed = max(0, int((now - game.turn_started_at).total_seconds() * 1000))
        if side_to_move(game) == "w":
            white = max(0, white - elapsed)
        else:
            black = max(0, black - elapsed)
    return white, black


def has_mating_material(position: Position, color: str) -> bool:
    """One-sided material test, including helpmates using enemy blockers.

    This is a material policy, not an exhaustive search of arbitrary locked
    positions. Two knights can mate cooperatively, though they cannot force it.
    """
    own = [
        (i, p.lower())
        for i, p in enumerate(position.board)
        if p != "." and p.isupper() == (color == "w") and p.lower() != "k"
    ]
    enemy = [
        p.lower()
        for p in position.board
        if p != "." and p.isupper() != (color == "w") and p.lower() != "k"
    ]
    if not own:
        return False
    if any(p in "pqr" for _, p in own):
        return True
    if any(p == "n" for _, p in own):
        return len(own) > 1 or any(p != "q" for p in enemy)
    colors = {(i // 8 + i % 8) % 2 for i, _ in own}
    all_bishops = {(i // 8 + i % 8) % 2 for i, p in enumerate(position.board) if p.lower() == "b"}
    return (
        len(colors) > 1 or any(p in "pn" for p in enemy) or (len(all_bishops) > 1 and bool(enemy))
    )


def finish_game(game: Game, result: str, termination: str, now: datetime) -> None:
    """End an active game. Exported from services.games; lives here so expire() can use it."""
    game.status = GameStatus.ABORTED if termination == "aborted" else GameStatus.FINISHED
    if termination == "aborted":
        game.rated = False
    game.result = result
    game.termination = termination
    game.ended_at = now
    game.draw_offer_from = None
    game.version += 1


def expire(game: Game, now: datetime) -> bool:
    if game.turn_started_at is None or game.status != GameStatus.ACTIVE:
        return False
    if game.first_move_deadline is not None:
        if now < game.first_move_deadline:
            return False
        if game.rated:
            game.aborted_by = side_to_move(game)
        finish_game(game, "*", "aborted", now)
        return True
    white, black = remaining(game, now)
    turn = side_to_move(game)
    if (white if turn == "w" else black) > 0:
        return False
    game.white_remaining_ms, game.black_remaining_ms = white, black
    finish_game(game, win_or_draw(game, opponent_color(turn)), "timeout", now)
    return True


def win_or_draw(game: Game, winner: str) -> str:
    """The timeout rule: a winner without mating material only draws."""
    if not has_mating_material(Position.from_fen(game.current_fen), winner):
        return "1/2-1/2"
    return "1-0" if winner == "w" else "0-1"


def abandon(game: Game, color: str, now: datetime) -> None:
    """`color` left a rated game for the whole grace period while the opponent stayed."""
    game.white_remaining_ms, game.black_remaining_ms = remaining(game, now)
    finish_game(game, win_or_draw(game, opponent_color(color)), "abandoned", now)


def forfeit_due(color: str, started_at: datetime, grace: timedelta) -> TextClause:
    """SQL twin of services.games.forfeit(): `color` has no live row, the opponent has
    one, and the grace period has run from the latest of leaving, the last refresh of
    a stale row and this worker's start (so a crash restart gives a fresh window)."""
    seat, other = ("white", "black") if color == "w" else ("black", "white")
    rows = "FROM game_presence p WHERE p.game_id = games.id AND p.user_id = games.{}_user_id"
    live = "EXISTS (SELECT 1 " + rows + " AND p.last_seen > clock_timestamp() - :window)"
    return text(
        f"NOT {live.format(seat)} AND {live.format(other)} AND GREATEST({seat}_gone_at, "
        f"(SELECT max(p.last_seen) {rows.format(seat)}), :started) + :grace "
        "<= clock_timestamp()"
    ).bindparams(window=PRESENCE_WINDOW, started=started_at, grace=grace)


async def sweep_once(database: Database, notifications: GameNotifications | None = None) -> None:
    changed = []
    async with database.sessions() as session, session.begin():
        # Bound each batch; SKIP LOCKED allows multiple workers without double results.
        games = (
            await session.scalars(
                select(Game)
                .where(
                    Game.status == GameStatus.ACTIVE,
                    Game.turn_started_at.is_not(None),
                    text(
                        "COALESCE(first_move_deadline, turn_started_at + "
                        "(CASE WHEN split_part(current_fen, ' ', 2) = 'w' "
                        "THEN white_remaining_ms ELSE black_remaining_ms END) "
                        "* interval '1 millisecond') "
                        "<= clock_timestamp()"
                    ),
                )
                .limit(100)
                .with_for_update(skip_locked=True)
            )
        ).all()
        now = await database_now(session)
        if database.clock_started_at is None:
            database.clock_started_at = now
        for game in games:
            game_id = game.id
            try:
                # One savepoint each, as in sweep_forfeits: one bad game never holds
                # back the other flags in the batch.
                async with session.begin_nested():
                    if not expire(game, now):
                        continue
                    await settle_ratings(session, game)
                    await notify_transaction(session, game_id)
            except Exception:
                _log_failure("Flag deferred: game %s failed", game_id)
                continue
            changed.append(game_id)
        await session.flush()
        changed += await sweep_forfeits(
            session, database.clock_started_at, timedelta(seconds=database.forfeit_grace_seconds)
        )
        # Rows left behind by a crashed process; live sockets refresh every few seconds.
        stale = (
            select(GamePresence.connection_id)
            .where(GamePresence.last_seen < text("clock_timestamp() - interval '1 day'"))
            .limit(100)
            .with_for_update(skip_locked=True)
        )
        await session.execute(delete(GamePresence).where(GamePresence.connection_id.in_(stale)))
    if notifications is not None:
        for game_id in changed:
            notifications.notify(game_id)


async def sweep_forfeits(
    session: AsyncSession, started_at: datetime, grace: timedelta
) -> list[UUID]:
    """Forfeit rated players who left; run after the flag sweep so a due flag wins."""
    due = [
        (game, color)
        for color in ("w", "b")
        for game in await session.scalars(
            select(Game)
            .where(
                Game.status == GameStatus.ACTIVE,
                Game.rated,  # bare, so ix_games_active_rated_* apply (see matchmaking)
                Game.kind == GameKind.MULTIPLAYER,
                Game.first_move_deadline.is_(None),
                forfeit_due(color, started_at, grace),
            )
            .limit(100)
            .with_for_update(skip_locked=True)
        )
    ]
    now = await database_now(session)
    changed = []
    for game, color in due:
        game_id = game.id
        try:
            # One savepoint each: a failure leaves the other results intact.
            async with session.begin_nested():
                if not expire(game, now):
                    abandon(game, color, now)
                await settle_ratings(session, game)
                await notify_transaction(session, game.id)
        except Exception:
            # Leaving the savepoint rolled it back; the other results stay intact.
            _log_failure("Forfeit deferred: game %s failed", game_id)
            continue
        changed.append(game_id)
    return changed


async def clock_worker(database: Database, notifications: GameNotifications | None = None) -> None:
    last_error = None
    while True:
        try:
            await sweep_once(database, notifications)
            last_error = None
        except SQLAlchemyError:
            logger.warning("Clock sweep deferred: database unavailable")
        except Exception as error:
            # A bug must not end the task: flags and forfeits would stop for good
            # while /health/ready still answers 200. CancelledError is not caught.
            # The same error again is logged without its traceback.
            if repr(error) == last_error:
                logger.warning("Clock sweep failed again: %r", error)
            else:
                logger.exception("Clock sweep failed")
            last_error = repr(error)
        await asyncio.sleep(0.5)
