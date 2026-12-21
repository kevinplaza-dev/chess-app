"""Participant-only online history and owner-only, unrated PGN imports."""

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import String, case, cast, func, literal, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.api.dependencies import SecurityDep, SessionDep, UserDep, client_address
from app.chess import ChessError
from app.chess.pgn import MAX_PGN_BYTES, export_pgn, parse_pgn
from app.db.models import Game, GameStatus, ImportedGame, RatingChange, User
from app.services.games import game_moves
from app.services.profiles import time_control_label
from app.services.rate_limit import charge_limit, enforce_rate_limit

router = APIRouter(prefix="/api/v1/history", tags=["history and PGN"])
Source = Literal["online", "import"]
# Resignation, agreement and board endings are "normal".
PGN_TERMINATIONS = {"aborted": "abandoned", "abandoned": "abandoned", "timeout": "time forfeit"}


class HistoryItem(BaseModel):
    id: UUID
    source: Source
    white: str
    black: str
    result: str
    status: str
    rated: bool
    time_control: str | None
    ply_count: int
    created_at: datetime
    rating_before: int | None
    rating_after: int | None
    final_fen: str | None  # null for imports


class HistoryPage(BaseModel):
    items: list[HistoryItem]
    page: int
    has_more: bool


class ActiveGame(BaseModel):
    id: UUID
    white: str
    black: str
    color: Literal["w", "b"]
    rated: bool
    time_control: str | None
    fen: str


class ActiveGames(BaseModel):
    games: list[ActiveGame]


class ReplayMove(BaseModel):
    uci: str
    san: str
    fen_after: str


class Replay(BaseModel):
    id: UUID
    source: Source
    headers: dict[str, str]
    initial_fen: str
    moves: list[ReplayMove]
    result: str
    termination: str | None
    pgn: str


class ImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pgn: Annotated[str, Field(min_length=1, max_length=MAX_PGN_BYTES)]


@router.get("", response_model=HistoryPage)
async def history(
    user: UserDep,
    session: SessionDep,
    page: Annotated[int, Query(ge=1, le=500)] = 1,
    source: Literal["all", "online", "import"] = "all",
) -> HistoryPage:
    white, black = aliased(User), aliased(User)
    online = (
        select(
            Game.id,
            literal("online").label("source"),
            func.coalesce(white.username, "Computer").label("white"),
            func.coalesce(black.username, "Computer").label("black"),
            Game.result,
            cast(Game.status, String).label("status"),
            Game.rated,
            time_control_label().label("time_control"),
            Game.ply_count,
            Game.created_at,
            RatingChange.rating_before,
            RatingChange.rating_after,
            Game.current_fen.label("final_fen"),
        )
        .outerjoin(white, white.id == Game.white_user_id)
        .outerjoin(black, black.id == Game.black_user_id)
        .outerjoin(
            RatingChange, (RatingChange.game_id == Game.id) & (RatingChange.user_id == user.id)
        )
        .where(
            or_(Game.white_user_id == user.id, Game.black_user_id == user.id),
            Game.status != GameStatus.ACTIVE,
        )
    )
    imported = select(
        ImportedGame.id,
        literal("import").label("source"),
        func.coalesce(ImportedGame.headers["White"].astext, "?").label("white"),
        func.coalesce(ImportedGame.headers["Black"].astext, "?").label("black"),
        ImportedGame.result,
        literal("imported").label("status"),
        literal(False).label("rated"),
        literal(None, String).label("time_control"),
        ImportedGame.ply_count,
        ImportedGame.created_at,
        literal(None).label("rating_before"),
        literal(None).label("rating_after"),
        literal(None, String).label("final_fen"),
    ).where(ImportedGame.owner_id == user.id)
    query = (
        union_all(online, imported)
        if source == "all"
        else online
        if source == "online"
        else imported
    ).subquery()
    async with session.begin():
        rows = (
            (
                await session.execute(
                    select(query)
                    .order_by(
                        query.c.created_at.desc(),
                        query.c.id.desc(),
                        query.c.source,
                    )
                    .limit(21)
                    .offset((page - 1) * 20)
                )
            )
            .mappings()
            .all()
        )
    return HistoryPage(
        items=[HistoryItem.model_validate(row) for row in rows[:20]],
        page=page,
        has_more=len(rows) > 20,
    )


@router.get("/active", response_model=ActiveGames)
async def active_games(user: UserDep, session: SessionDep) -> ActiveGames:
    """The viewer's unfinished games of any kind, so each can be found and continued."""
    white, black = aliased(User), aliased(User)
    async with session.begin():
        rows = (
            (
                await session.execute(
                    select(
                        Game.id,
                        func.coalesce(white.username, "Computer").label("white"),
                        func.coalesce(black.username, "Computer").label("black"),
                        case((Game.white_user_id == user.id, "w"), else_="b").label("color"),
                        Game.rated,
                        time_control_label().label("time_control"),
                        Game.current_fen.label("fen"),
                    )
                    .outerjoin(white, white.id == Game.white_user_id)
                    .outerjoin(black, black.id == Game.black_user_id)
                    .where(
                        or_(Game.white_user_id == user.id, Game.black_user_id == user.id),
                        Game.status == GameStatus.ACTIVE,
                    )
                    .order_by(Game.rated.desc(), Game.created_at.desc(), Game.id.desc())
                    .limit(10)
                )
            )
            .mappings()
            .all()
        )
    return ActiveGames(games=[ActiveGame.model_validate(row) for row in rows])


@router.post("/import", status_code=201, response_model=Replay)
async def import_game(
    data: ImportRequest,
    request: Request,
    user: UserDep,
    session: SessionDep,
    security: SecurityDep,
) -> Replay:
    await enforce_rate_limit(session, security.throttle_key("pgn-user", str(user.id)), 5, 60)
    ip_key = security.throttle_key("pgn-ip", client_address(request))
    await enforce_rate_limit(session, ip_key, 20, 60)
    # Do not hold a DB transaction/connection while parsing untrusted chess text.
    # Bounded worker concurrency keeps import work off the ASGI event loop.
    limiter: CapacityLimiter = request.app.state.pgn_limiter
    try:
        parsed = await to_thread.run_sync(parse_pgn, data.pgn, limiter=limiter)
        canonical = parsed.export()
    except ChessError as exc:
        raise HTTPException(422, str(exc)) from exc
    async with session.begin():
        # Only stored imports count: a daily budget bounds what one account adds to the database.
        await charge_limit(session, security.throttle_key("pgn-day", str(user.id)), 50, 86400)
        archive = ImportedGame(
            owner_id=user.id,
            headers=parsed.headers,
            initial_fen=parsed.initial_fen,
            moves=[{"uci": m.uci, "san": m.san, "fen_after": m.fen_after} for m in parsed.moves],
            result=parsed.result,
            ply_count=len(parsed.moves),
            pgn=canonical,
        )
        session.add(archive)
        await session.flush()
        return imported_replay(archive)


def imported_replay(archive: ImportedGame) -> Replay:
    return Replay(
        id=archive.id,
        source="import",
        headers=archive.headers,
        initial_fen=archive.initial_fen,
        moves=[ReplayMove.model_validate(move) for move in archive.moves],
        result=archive.result,
        termination=None,
        pgn=archive.pgn,
    )


async def load_replay(session: AsyncSession, user: User, source: Source, game_id: UUID) -> Replay:
    async with session.begin():
        if source == "import":
            archive = await session.scalar(
                select(ImportedGame).where(
                    ImportedGame.id == game_id, ImportedGame.owner_id == user.id
                )
            )
            if archive is None:
                raise HTTPException(404, "Game not found")
            return imported_replay(archive)
        game = await session.scalar(
            select(Game).where(
                Game.id == game_id,
                Game.status != GameStatus.ACTIVE,
                or_(Game.white_user_id == user.id, Game.black_user_id == user.id),
            )
        )
        if game is None:
            raise HTTPException(404, "Game not found")
        names: dict[UUID | None, str] = {
            player_id: name
            for player_id, name in await session.execute(
                select(User.id, User.username).where(
                    User.id.in_(
                        [value for value in (game.white_user_id, game.black_user_id) if value]
                    )
                )
            )
        }
        moves = await game_moves(session, game.id)
        date = game.created_at.astimezone(UTC).strftime("%Y.%m.%d")
        headers = {
            "Event": "Chess Room rated game" if game.rated else "Chess Room private game",
            "Site": "Chess Room",
            "Date": date,
            "Round": "-",
            "White": names.get(game.white_user_id, "Computer"),
            "Black": names.get(game.black_user_id, "Computer"),
            "Result": game.result,
            "TimeControl": f"{game.initial_time_ms // 1000}+{game.increment_ms // 1000}"
            if game.turn_started_at is not None
            else "-",
            "Termination": PGN_TERMINATIONS.get(game.termination or "", "normal"),
        }
        for change in await session.scalars(
            select(RatingChange).where(RatingChange.game_id == game.id)
        ):
            color = "White" if change.user_id == game.white_user_id else "Black"
            headers[f"{color}Elo"] = str(change.rating_before)
        return Replay(
            id=game.id,
            source="online",
            headers=headers,
            initial_fen=game.initial_fen,
            moves=[ReplayMove(uci=m.uci, san=m.san, fen_after=m.fen_after) for m in moves],
            result=game.result,
            termination=game.termination,
            pgn=export_pgn(headers, game.initial_fen, [m.san for m in moves]),
        )


@router.get("/{source}/{game_id}", response_model=Replay)
async def replay(source: Source, game_id: UUID, user: UserDep, session: SessionDep) -> Replay:
    return await load_replay(session, user, source, game_id)


@router.get("/{source}/{game_id}/pgn", response_class=PlainTextResponse)
async def download(
    source: Source, game_id: UUID, user: UserDep, session: SessionDep
) -> PlainTextResponse:
    record = await load_replay(session, user, source, game_id)
    return PlainTextResponse(
        record.pgn,
        media_type="application/x-chess-pgn",
        headers={
            "Content-Disposition": f'attachment; filename="chess-room-{game_id}.pgn"',
        },
    )
