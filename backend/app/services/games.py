"""Durable game operations. Lock the game row before reading or writing its moves."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from anyio import to_thread
from fastapi import HTTPException
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chess import Game as EngineGame
from app.chess import Position
from app.chess.notation import san
from app.db.models import (
    Game,
    GameKind,
    GamePresence,
    GameStatus,
    Move,
    RatingChange,
    TimeControl,
    User,
    UserRating,
)
from app.services.clocks import (
    FIRST_MOVE_WINDOW,
    PRESENCE_WINDOW,
    PRESETS,
    database_now,
    expire,
    finish_game,
    new_timed_game,
    opponent_color,
    remaining,
    side_to_move,
)
from app.services.engine_cache import EngineCache
from app.services.notifications import notify_transaction
from app.services.ratings import settle_ratings

GAME_ENDED = "Game has ended"

TERMINATIONS = {
    "checkmate": "checkmate",
    "stalemate": "stalemate",
    "insufficient_material": "insufficient_material",
    "threefold_repetition": "repetition",
    "fivefold_repetition": "repetition",
    "fifty_moves": "fifty_move",
    "seventy_five_moves": "seventy_five_move",
}


def color_of(game: Game, user_id: UUID | None) -> str:
    return "w" if user_id == game.white_user_id else "b"


async def game_moves(session: AsyncSession, game_id: UUID) -> Sequence[Move]:
    """The game's moves in ply order."""
    return (
        await session.scalars(select(Move).where(Move.game_id == game_id).order_by(Move.ply))
    ).all()


def turn_user_id(game: Game) -> UUID | None:
    """The vacant seat belongs to the computer."""
    return game.white_user_id if side_to_move(game) == "w" else game.black_user_id


async def is_present(session: AsyncSession, game: Game, user_id: UUID) -> bool:
    """Whether the player has an open page: a presence row refreshed recently."""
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


async def locked_game(
    session: AsyncSession, game_id: UUID, user_id: UUID, *, write: bool = False
) -> Game:
    # Shared locks keep game and move rows in one snapshot while allowing both
    # players to reconnect concurrently. Applying a move takes an exclusive lock.
    # populate_existing: guard against a stale identity-map copy if a caller ever pre-reads.
    statement = (
        select(Game)
        .where(Game.id == game_id)
        .with_for_update(read=not write)
        .execution_options(populate_existing=True)
    )
    game = await session.scalar(statement)
    if game is None or user_id not in (game.white_user_id, game.black_user_id):
        raise HTTPException(404, "Game not found")
    return game


def forfeit(
    game: Game,
    now: datetime,
    grace_seconds: int,
    last_seen: dict[UUID, datetime],
    started_at: datetime | None,
) -> dict[str, Any] | None:
    """Time left before an absent rated player forfeits; clocks.forfeit_due() is the
    sweep's twin. `last_seen` maps each player to their latest presence refresh."""
    if not game.rated or game.status != GameStatus.ACTIVE or game.first_move_deadline is not None:
        return None

    def live(user_id: UUID | None) -> bool:
        seen = last_seen.get(user_id) if user_id is not None else None
        return seen is not None and seen > now - PRESENCE_WINDOW

    seats = (
        ("w", game.white_user_id, game.white_gone_at, game.black_user_id),
        ("b", game.black_user_id, game.black_gone_at, game.white_user_id),
    )
    for color, user_id, gone_at, opponent_id in seats:
        if live(user_id) or not live(opponent_id):
            continue
        since = [t for t in (gone_at, last_seen.get(user_id) if user_id else None, started_at) if t]
        if not since:
            return None
        deadline = max(since) + timedelta(seconds=grace_seconds)
        return {"color": color, "ms": max(0, int((deadline - now).total_seconds() * 1000))}
    return None


@dataclass
class PublicView:
    """What anyone allowed to see the board may see, plus what snapshot() builds on."""

    state: dict[str, Any]
    now: datetime
    moves: Sequence[Move]
    rating_changes: dict[UUID, RatingChange]
    legal_moves: list[str]


async def public_view(session: AsyncSession, game: Game, *, legal_moves: bool) -> PublicView:
    def board() -> tuple[dict[str, Any], list[str]]:
        position = Position.from_fen(game.current_fen)
        legal = (
            [m.uci() for m in position.legal_moves()]
            if legal_moves and game.status == GameStatus.ACTIVE
            else []
        )
        return {
            "fen": game.current_fen,
            "board": list(position.board),
            "turn": position.turn,
            "check": position.is_check(),
            "ending": game.termination,
        }, legal

    moves = await game_moves(session, game.id)
    now = await database_now(session)
    white, black = remaining(game, now)
    multiplayer = game.kind == GameKind.MULTIPLAYER
    player_ids = [player for player in (game.white_user_id, game.black_user_id) if player]
    players = {
        player_id: (username, rating, avatar_key)
        for player_id, username, rating, avatar_key in await session.execute(
            select(User.id, User.username, UserRating.rating, User.avatar_key)
            .outerjoin(
                UserRating,
                and_(UserRating.user_id == User.id, UserRating.speed == game.speed),
            )
            .where(User.id.in_(player_ids))
        )
    }
    rating_changes = (
        {
            change.user_id: change
            for change in await session.scalars(
                select(RatingChange).where(RatingChange.game_id == game.id)
            )
        }
        if game.rated and game.status == GameStatus.FINISHED
        else {}
    )

    def seat(player_id: UUID | None) -> dict[str, Any]:
        """The vacant seat is the computer's: no avatar, and computer games show no ratings."""
        player = players.get(player_id) if player_id is not None else None
        rating = None
        if player_id is not None and multiplayer:
            change = rating_changes.get(player_id)
            rating = change.rating_after if change else player[1] if player else None
        return {
            "username": player[0] if player else "Computer",
            "rating": rating,
            "avatar_key": player[2] if player else None,
        }

    position, legal = await to_thread.run_sync(board)
    state = {
        "type": "state",
        "id": str(game.id),
        "version": game.version,
        "activity_version": game.activity_version,
        "status": game.status.value,
        "result": game.result,
        "termination": game.termination,
        "white": seat(game.white_user_id),
        "black": seat(game.black_user_id),
        "clock": {
            "white_ms": white,
            "black_ms": black,
            "running": game.turn_started_at is not None
            and game.status == GameStatus.ACTIVE
            and game.first_move_deadline is None,
            "first_move_ms": max(0, int((game.first_move_deadline - now).total_seconds() * 1000))
            if game.first_move_deadline is not None and game.status == GameStatus.ACTIVE
            else None,
            "timed": game.turn_started_at is not None,
            "initial_ms": game.initial_time_ms,
            "increment_ms": game.increment_ms,
        },
        "position": position,
        "moves": [{"uci": m.uci, "san": m.san} for m in moves],
    }
    return PublicView(state, now, moves, rating_changes, legal)


async def public_state(session: AsyncSession, game: Game) -> dict[str, Any]:
    """Spectator state: no legal moves, chat, rating changes, request IDs or user IDs."""
    return (await public_view(session, game, legal_moves=False)).state


async def snapshot(
    session: AsyncSession,
    game: Game,
    user_id: UUID,
    *,
    forfeit_grace_seconds: int,
    clock_started_at: datetime | None = None,
) -> dict[str, Any]:
    view = await public_view(session, game, legal_moves=True)
    public, now = view.state, view.now
    color = color_of(game, user_id)
    mine, theirs = (
        (public["white"], public["black"]) if color == "w" else (public["black"], public["white"])
    )
    last_seen: dict[UUID, datetime] = {
        player_id: seen
        for player_id, seen in await session.execute(
            select(GamePresence.user_id, func.max(GamePresence.last_seen))
            .where(GamePresence.game_id == game.id)
            .group_by(GamePresence.user_id)
        )
    }
    live = {player_id for player_id, seen in last_seen.items() if seen > now - PRESENCE_WINDOW}
    rating_change = view.rating_changes.get(user_id)
    multiplayer = game.kind == GameKind.MULTIPLAYER
    return {
        "type": "state",
        "id": public["id"],
        "version": game.version,
        "activity_version": game.activity_version,
        "color": color,
        "result": game.result,
        "status": public["status"],
        "termination": game.termination,
        "draw_offer": game.draw_offer_from,
        "presence": {
            "white": game.white_user_id is not None and game.white_user_id in live,
            "black": game.black_user_id is not None and game.black_user_id in live,
        },
        "forfeit": forfeit(game, now, forfeit_grace_seconds, last_seen, clock_started_at),
        "rematch": {
            "offer_from": game.rematch_offer_from,
            "game_id": str(game.rematch_game_id) if game.rematch_game_id else None,
        }
        if multiplayer and game.status != GameStatus.ACTIVE
        else None,
        "watchable": game.watch_key_hash is not None,
        "ai_level": game.ai_level,
        "opponent": theirs["username"],
        "player_rating": mine["rating"],
        "opponent_rating": theirs["rating"],
        "player_avatar_key": mine["avatar_key"],
        "opponent_avatar_key": theirs["avatar_key"],
        "rated": game.rated,
        "rating_change": (
            {"before": rating_change.rating_before, "after": rating_change.rating_after}
            if rating_change is not None
            else None
        ),
        "clock": public["clock"],
        "position": {**public["position"], "legal_moves": view.legal_moves},
        "moves": [
            {"uci": m.uci, "san": m.san, "request_id": str(m.client_request_id)} for m in view.moves
        ],
    }


async def play(
    session: AsyncSession,
    game: Game,
    user_id: UUID | None,
    version: int,
    request_id: UUID,
    uci: str,
    *,
    cache: EngineCache,
) -> bool:
    """False once the move is recorded (or already was); True if a due flag ended the game."""
    moves = await game_moves(session, game.id)
    for old in moves:
        if old.client_request_id == request_id:
            # The mover is the opposite of the side to move after this ply.
            owner = game.white_user_id if old.fen_after.split()[1] == "b" else game.black_user_id
            if owner != user_id or old.uci != uci:
                raise HTTPException(409, "Request ID already used")
            return False
    if game.status != GameStatus.ACTIVE:
        raise HTTPException(409, GAME_ENDED)
    if version != game.version:
        raise HTTPException(409, "Position changed; synchronized current state")
    if turn_user_id(game) != user_id:
        raise HTTPException(403, "It is not your turn")
    if len(moves) >= 20000:
        raise HTTPException(409, "Game move limit reached")
    now = await database_now(session)
    if await settle_due_flag(session, game, now):
        return True

    def advance() -> tuple[EngineGame, str]:
        engine = cache.restore(
            game.id, game.version, game.initial_fen, tuple(move.uci for move in moves)
        )
        notation = san(engine.position, uci)
        engine.push(uci)
        if engine.outcome() is None and (claims := engine.claimable_draws()):
            engine.claim_draw(claims[0])
        return engine, notation

    engine, notation = await to_thread.run_sync(advance)
    if game.first_move_deadline is not None:
        game.turn_started_at = await database_now(session)
        game.first_move_deadline = (
            game.turn_started_at + FIRST_MOVE_WINDOW if game.ply_count == 0 else None
        )
    elif game.turn_started_at is not None:
        white, black = remaining(game, now)
        if side_to_move(game) == "w":
            white += game.increment_ms
        else:
            black += game.increment_ms
        game.white_remaining_ms, game.black_remaining_ms = white, black
        # Validation time is not charged to the opponent.
        game.turn_started_at = await database_now(session)
    if game.draw_offer_from not in (None, side_to_move(game)):
        # Moving declines the opponent's offer; the offerer's own move keeps it.
        game.draw_offer_from = None
        game.activity_version += 1
    game.current_fen = engine.position.fen()
    game.ply_count += 1
    outcome = engine.outcome()
    if outcome:
        finish_game(
            game, outcome.result, TERMINATIONS[outcome.reason], await database_now(session)
        )
    else:
        game.version += 1
    session.add(
        Move(
            game_id=game.id,
            ply=game.ply_count,
            client_request_id=request_id,
            uci=uci,
            san=notation,
            fen_after=game.current_fen,
            white_remaining_ms=game.white_remaining_ms,
            black_remaining_ms=game.black_remaining_ms,
        )
    )
    if outcome:
        await settle_ratings(session, game)
    await session.flush()
    await notify_transaction(session, game.id)
    return False


async def settle_due_flag(session: AsyncSession, game: Game, now: datetime) -> bool:
    """Finish a game whose flag or first-move deadline is due. Caller holds the write lock."""
    if not expire(game, now):
        return False
    await settle_ratings(session, game)
    await session.flush()
    await notify_transaction(session, game.id)
    return True


async def end_game(
    session: AsyncSession, game: Game, result: str, termination: str, now: datetime
) -> None:
    """Resignation, abort or agreement: the running clock stops at `now`."""
    game.white_remaining_ms, game.black_remaining_ms = remaining(game, now)
    finish_game(game, result, termination, now)
    await settle_ratings(session, game)
    await session.flush()
    await notify_transaction(session, game.id)


async def touch_activity(session: AsyncSession, game: Game) -> None:
    game.activity_version += 1
    await session.flush()
    await notify_transaction(session, game.id)


async def resign(session: AsyncSession, game: Game, user_id: UUID, now: datetime) -> None:
    """Caller holds the write lock and has already settled any due flag."""
    if game.status != GameStatus.ACTIVE:
        raise HTTPException(409, GAME_ENDED)
    if game.first_move_deadline is not None:
        if game.rated and color_of(game, user_id) == side_to_move(game):
            game.aborted_by = side_to_move(game)
        await end_game(session, game, "*", "aborted", now)
        return
    result = "0-1" if color_of(game, user_id) == "w" else "1-0"
    await end_game(session, game, result, "resignation", now)


async def draw(
    session: AsyncSession, game: Game, user_id: UUID, action: str, now: datetime
) -> None:
    """Caller holds the write lock and has already settled any due flag."""
    if game.kind != GameKind.MULTIPLAYER:
        raise HTTPException(403, "Draw offers need another player")
    if game.status != GameStatus.ACTIVE:
        raise HTTPException(409, GAME_ENDED)
    color = color_of(game, user_id)
    theirs = game.draw_offer_from == opponent_color(color)
    if action == "offer":
        if game.ply_count < 2:
            raise HTTPException(409, "Both players must move before a draw offer")
        if theirs:
            # Crossing offers agree.
            await end_game(session, game, "1/2-1/2", "agreement", now)
        elif game.draw_offer_from is None:
            game.draw_offer_from = color
            await touch_activity(session, game)
        return
    if not theirs:
        raise HTTPException(409, "There is no draw offer from your opponent")
    if action == "accept":
        await end_game(session, game, "1/2-1/2", "agreement", now)
    else:
        game.draw_offer_from = None
        await touch_activity(session, game)


def time_control(game: Game) -> TimeControl:
    for control, (initial, increment, _) in PRESETS.items():
        if (initial, increment) == (game.initial_time_ms, game.increment_ms):
            return control
    raise HTTPException(409, "This time control cannot be replayed")


def rematch_creates(game: Game, user_id: UUID) -> bool:
    """Whether this player's rematch offer or accept would start a new game now."""
    return (
        game.kind == GameKind.MULTIPLAYER
        and game.status != GameStatus.ACTIVE
        and game.rematch_game_id is None
        and user_id in (game.white_user_id, game.black_user_id)
        and game.rematch_offer_from == opponent_color(color_of(game, user_id))
    )


async def rematch(
    session: AsyncSession, game: Game, user_id: UUID, action: str, now: datetime
) -> None:
    """Caller holds the write lock, so concurrent accepts create one game."""
    if game.kind != GameKind.MULTIPLAYER:
        raise HTTPException(403, "Rematches need another player")
    if game.status == GameStatus.ACTIVE:
        raise HTTPException(409, "The game is still in progress")
    if game.rematch_game_id is not None:
        if action in ("offer", "accept"):
            return
        raise HTTPException(409, "The rematch has already started")
    color = color_of(game, user_id)
    theirs = game.rematch_offer_from == opponent_color(color)
    if action == "offer" and not theirs:
        if game.rematch_offer_from is None:
            game.rematch_offer_from = color
            await touch_activity(session, game)
        return
    if action in ("accept", "offer"):
        if not theirs:
            raise HTTPException(409, "There is no rematch offer from your opponent")
        if game.white_user_id is None or game.black_user_id is None:
            raise HTTPException(409, "Rematches need another player")
        opponent_id = game.black_user_id if color == "w" else game.white_user_id
        if not await is_present(session, game, opponent_id):
            raise HTTPException(409, "Your opponent has left")
        new = new_timed_game(
            game.black_user_id, game.white_user_id, time_control(game), now, rated=False
        )
        session.add(new)
        await session.flush()
        game.rematch_game_id = new.id
        game.rematch_offer_from = None
    elif (action == "decline" and theirs) or (
        action == "cancel" and game.rematch_offer_from == color
    ):
        game.rematch_offer_from = None
    else:
        raise HTTPException(409, "There is no matching rematch offer")
    await touch_activity(session, game)
