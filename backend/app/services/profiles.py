"""Read-only queries for the public leaderboard and player profiles.

Only active players appear, and only rated (matchmaking) games are shown in public.
Nothing here selects an email address.
"""

import re
from uuid import UUID

from sqlalchemy import Integer, String, case, cast, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql import ColumnElement, Subquery

from app.db.models import Game, GameStatus, RatingChange, Speed, User, UserRating
from app.schemas.profiles import (
    LeaderboardMe,
    LeaderboardPage,
    LeaderboardRow,
    PublicProfile,
    RatingHistory,
    RatingPoint,
    RecentGame,
    SpeedStats,
)

PAGE_SIZE = 25
PROVISIONAL_GAMES = 5
RECENT_GAMES = 10
HISTORY_POINTS = 200
USERNAME = re.compile(r"^[A-Za-z0-9_]{3,24}$")
WHITE_OUTCOME = {"1-0": "win", "0-1": "loss", "1/2-1/2": "draw"}
BLACK_OUTCOME = {"1-0": "loss", "0-1": "win", "1/2-1/2": "draw"}


def time_control_label() -> ColumnElement[str | None]:
    """'3+2' style label; same expression as the history list (untimed legacy games -> NULL)."""
    return case(
        (Game.turn_started_at.is_(None), literal(None, String)),
        else_=(
            cast(cast(Game.initial_time_ms / 60000, Integer), String)
            + "+"
            + cast(cast(Game.increment_ms / 1000, Integer), String)
        ),
    )


def games_played() -> ColumnElement[int]:
    return UserRating.wins + UserRating.losses + UserRating.draws


def ranked_rows(speed: Speed) -> Subquery:
    """Qualifying rows for one speed with competition rank and position.

    Qualifying = active player with at least one rated game in this speed.
    rank() gives 1,2,2,4 for ties; row_number() gives the position used for paging.
    """
    order = (UserRating.rating.desc(), UserRating.user_id)
    return (
        select(
            UserRating.user_id,
            User.username,
            User.avatar_key,
            UserRating.rating,
            games_played().label("games"),
            UserRating.wins,
            UserRating.losses,
            UserRating.draws,
            func.rank().over(order_by=UserRating.rating.desc()).label("rank"),
            func.row_number().over(order_by=order).label("position"),
            func.count().over().label("total"),
        )
        .join(User, User.id == UserRating.user_id)
        .where(
            UserRating.speed == speed,
            User.is_active.is_(True),
            games_played() >= 1,
        )
        .subquery()
    )


async def leaderboard(
    session: AsyncSession, speed: Speed, page: int, viewer: User | None
) -> LeaderboardPage:
    ranked = ranked_rows(speed)
    async with session.begin():
        # One extra row tells us whether a next page exists.
        rows = (
            (
                await session.execute(
                    select(ranked)
                    .order_by(ranked.c.position)
                    .offset((page - 1) * PAGE_SIZE)
                    .limit(PAGE_SIZE + 1)
                )
            )
            .mappings()
            .all()
        )
        # Past the last page there are no rows to carry the window count.
        total = (
            rows[0]["total"]
            if rows
            else await session.scalar(select(func.count()).select_from(ranked))
        )
        mine = None
        if viewer is not None:
            mine = (
                (await session.execute(select(ranked).where(ranked.c.user_id == viewer.id)))
                .mappings()
                .one_or_none()
            )
    items = [
        LeaderboardRow(
            rank=row["rank"],
            username=row["username"],
            avatar_key=row["avatar_key"],
            rating=row["rating"],
            games=row["games"],
            wins=row["wins"],
            losses=row["losses"],
            draws=row["draws"],
            provisional=row["games"] < PROVISIONAL_GAMES,
        )
        for row in rows[:PAGE_SIZE]
    ]
    me = (
        LeaderboardMe(
            rank=mine["rank"],
            page=(mine["position"] - 1) // PAGE_SIZE + 1,
            rating=mine["rating"],
            games=mine["games"],
            provisional=mine["games"] < PROVISIONAL_GAMES,
        )
        if mine is not None
        else None
    )
    return LeaderboardPage(
        speed=speed,
        page=page,
        page_size=PAGE_SIZE,
        total=total or 0,
        has_more=len(rows) > PAGE_SIZE,
        items=items,
        me=me,
    )


async def find_player(session: AsyncSession, username: str) -> User | None:
    """Active player by case-insensitive name; None for unknown, inactive or malformed."""
    if not USERNAME.fullmatch(username):
        return None
    user: User | None = await session.scalar(
        select(User).where(User.username == username.lower(), User.is_active.is_(True))
    )
    return user


async def profile(session: AsyncSession, user: User, viewer: User | None) -> PublicProfile:
    """Caller has an open transaction; `user` is an active player."""
    stats = {
        row.speed: row
        for row in await session.scalars(select(UserRating).where(UserRating.user_id == user.id))
    }
    peaks: dict[Speed, int] = {
        speed: best
        for speed, best in await session.execute(
            select(RatingChange.speed, func.max(RatingChange.rating_after))
            .where(RatingChange.user_id == user.id)
            .group_by(RatingChange.speed)
        )
    }
    ratings: list[SpeedStats] = []
    for speed in Speed:
        row = stats.get(speed)
        rating = row.rating if row else 1200
        wins, losses, draws = (row.wins, row.losses, row.draws) if row else (0, 0, 0)
        games = wins + losses + draws
        rank = None
        if games >= 1:
            # Standard competition rank: one more than the qualifying players rated higher.
            higher = await session.scalar(
                select(func.count())
                .select_from(UserRating)
                .join(User, User.id == UserRating.user_id)
                .where(
                    UserRating.speed == speed,
                    UserRating.rating > rating,
                    User.is_active.is_(True),
                    games_played() >= 1,
                )
            )
            rank = (higher or 0) + 1
        ratings.append(
            SpeedStats(
                speed=speed,
                rating=rating,
                games=games,
                wins=wins,
                losses=losses,
                draws=draws,
                peak=max(rating, peaks.get(speed) or rating),
                rank=rank,
                provisional=games < PROVISIONAL_GAMES,
            )
        )
    return PublicProfile(
        username=user.username,
        avatar_key=user.avatar_key,
        created_at=user.created_at,
        is_me=viewer is not None and viewer.id == user.id,
        ratings=ratings,
        recent_games=await recent_games(session, user.id, viewer),
    )


async def recent_games(
    session: AsyncSession, user_id: UUID, viewer: User | None
) -> list[RecentGame]:
    """Last rated, finished games. Friend, unrated and computer games stay private."""
    opponent = aliased(User)
    is_white = Game.white_user_id == user_id
    rows = (
        (
            await session.execute(
                select(
                    Game.id,
                    Game.speed,
                    time_control_label().label("time_control"),
                    Game.white_user_id,
                    Game.black_user_id,
                    Game.result,
                    Game.termination,
                    Game.ended_at,
                    opponent.username.label("opponent"),
                    opponent.avatar_key.label("opponent_avatar_key"),
                    RatingChange.rating_before,
                    RatingChange.rating_after,
                )
                .join(
                    RatingChange,
                    (RatingChange.game_id == Game.id) & (RatingChange.user_id == user_id),
                )
                .join(
                    opponent,
                    opponent.id == case((is_white, Game.black_user_id), else_=Game.white_user_id),
                )
                .where(
                    or_(is_white, Game.black_user_id == user_id),
                    Game.rated.is_(True),
                    Game.status == GameStatus.FINISHED,
                )
                .order_by(Game.ended_at.desc(), Game.id.desc())
                .limit(RECENT_GAMES)
            )
        )
        .mappings()
        .all()
    )
    games: list[RecentGame] = []
    for row in rows:
        white = row["white_user_id"] == user_id
        games.append(
            RecentGame(
                id=row["id"],
                speed=row["speed"],
                time_control=row["time_control"],
                color="white" if white else "black",
                opponent=row["opponent"],
                opponent_avatar_key=row["opponent_avatar_key"],
                result=row["result"],
                outcome=(WHITE_OUTCOME if white else BLACK_OUTCOME)[row["result"]],
                termination=row["termination"],
                rating_before=row["rating_before"],
                rating_after=row["rating_after"],
                ended_at=row["ended_at"],
                viewer_can_replay=viewer is not None
                and viewer.id in (row["white_user_id"], row["black_user_id"]),
            )
        )
    return games


async def rating_history(session: AsyncSession, user_id: UUID, speed: Speed) -> RatingHistory:
    """The latest HISTORY_POINTS rating changes, returned oldest first for charting."""
    rows = (
        await session.execute(
            select(RatingChange.created_at, RatingChange.rating_after, RatingChange.game_id)
            .where(RatingChange.user_id == user_id, RatingChange.speed == speed)
            .order_by(RatingChange.created_at.desc(), RatingChange.game_id.desc())
            .limit(HISTORY_POINTS)
        )
    ).all()
    return RatingHistory(
        speed=speed,
        points=[
            RatingPoint(at=at, rating=rating, game_id=game_id)
            for at, rating, game_id in reversed(rows)
        ],
    )
