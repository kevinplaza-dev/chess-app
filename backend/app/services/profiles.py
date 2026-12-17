"""Read-only queries for the public leaderboard and player profiles.

Only active players appear, and only rated (matchmaking) games are shown in public.
Nothing here selects an email address.
"""

import re
from uuid import UUID

from sqlalchemy import Integer, Select, String, and_, case, cast, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql import ColumnElement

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
MAX_PAGE = 1000  # the router rejects page > MAX_PAGE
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


def qualifying_ratings(speed: Speed | None = None) -> Select[tuple[int]]:
    """count(*) over qualifying rows: active players with at least one rated game.

    Callers add .where(...) for the rows they want counted; the counts are ranges over
    ix_user_ratings_leaderboard (speed, rating DESC, user_id). Deactivated players are
    excluded with NOT IN (a small hashed set) rather than a join, which keeps counts
    from hash-joining every row against users.
    """
    inactive = select(User.id).where(User.is_active.is_(False))
    query = select(func.count()).where(UserRating.user_id.not_in(inactive), games_played() >= 1)
    return query if speed is None else query.where(UserRating.speed == speed)


async def players_rated_above(session: AsyncSession, ratings: dict[Speed, int]) -> dict[Speed, int]:
    """For each speed, how many qualifying players are rated strictly above the rating.

    Standard competition rank (1, 2, 2, 4) is this count plus one. One query for all speeds.
    """
    if not ratings:
        return {}
    above = or_(
        *(
            and_(UserRating.speed == speed, UserRating.rating > rating)
            for speed, rating in ratings.items()
        )
    )
    query = (
        qualifying_ratings().add_columns(UserRating.speed).where(above).group_by(UserRating.speed)
    )
    counts = {speed: count for count, speed in await session.execute(query)}
    return {speed: counts.get(speed, 0) for speed in ratings}


async def use_snapshot(session: AsyncSession) -> None:
    """Make every read in the caller's (just begun) transaction see one snapshot.

    Must run before the transaction's first statement. Read-only, so REPEATABLE READ
    never raises serialization errors; it only stops counts and rows disagreeing when
    a game finishes mid-request.
    """
    await session.connection(execution_options={"isolation_level": "REPEATABLE READ"})


async def leaderboard(
    session: AsyncSession, speed: Speed, page: int, viewer: User | None
) -> LeaderboardPage:
    offset = (page - 1) * PAGE_SIZE
    async with session.begin():
        await use_snapshot(session)
        # Walks ix_user_ratings_leaderboard in order; one extra row tells us whether a next
        # page exists.
        rows = (
            await session.execute(
                select(
                    User.username,
                    User.avatar_key,
                    UserRating.rating,
                    UserRating.wins,
                    UserRating.losses,
                    UserRating.draws,
                )
                .join(User, User.id == UserRating.user_id)
                .where(UserRating.speed == speed, User.is_active.is_(True), games_played() >= 1)
                .order_by(UserRating.rating.desc(), UserRating.user_id)
                .offset(offset)
                .limit(PAGE_SIZE + 1)
            )
        ).all()
        total = await session.scalar(qualifying_ratings(speed)) or 0
        # Rank of the first row on the page; later rows follow from position (see below).
        first_rank = (
            (await players_rated_above(session, {speed: rows[0].rating}))[speed] + 1 if rows else 0
        )
        me = await leaderboard_me(session, speed, viewer) if viewer is not None else None

    items: list[LeaderboardRow] = []
    for index, row in enumerate(rows[:PAGE_SIZE]):
        games = row.wins + row.losses + row.draws
        if index == 0:
            rank = first_rank
        elif row.rating == items[-1].rating:
            rank = items[-1].rank  # a tie shares the previous row's rank
        else:
            rank = offset + index + 1  # first of a new rating: rank equals position
        items.append(
            LeaderboardRow(
                rank=rank,
                username=row.username,
                avatar_key=row.avatar_key,
                rating=row.rating,
                games=games,
                wins=row.wins,
                losses=row.losses,
                draws=row.draws,
                provisional=games < PROVISIONAL_GAMES,
            )
        )
    return LeaderboardPage(
        speed=speed,
        page=page,
        page_size=PAGE_SIZE,
        total=total,
        # Never point past the last page the API accepts.
        has_more=len(rows) > PAGE_SIZE and page < MAX_PAGE,
        items=items,
        me=me,
    )


async def leaderboard_me(session: AsyncSession, speed: Speed, viewer: User) -> LeaderboardMe | None:
    """The viewer's rank and the page holding their row, or None if they do not qualify."""
    mine = await session.scalar(
        select(UserRating)
        .join(User, User.id == UserRating.user_id)
        .where(
            UserRating.user_id == viewer.id,
            UserRating.speed == speed,
            User.is_active.is_(True),
            games_played() >= 1,
        )
    )
    if mine is None:
        return None
    # rank = 1 + players above; position also counts equal ratings ordered before us by user id.
    above, tied_before = (
        await session.execute(
            qualifying_ratings(speed)
            .with_only_columns(
                func.count().filter(UserRating.rating > mine.rating),
                func.count().filter(UserRating.rating == mine.rating),
            )
            .where(
                or_(
                    UserRating.rating > mine.rating,
                    and_(UserRating.rating == mine.rating, UserRating.user_id < viewer.id),
                )
            )
        )
    ).one()
    position = above + tied_before + 1
    games = mine.wins + mine.losses + mine.draws
    return LeaderboardMe(
        rank=above + 1,
        # The API only serves pages 1..MAX_PAGE; clamp so the link always works.
        page=min((position - 1) // PAGE_SIZE + 1, MAX_PAGE),
        rating=mine.rating,
        games=games,
        provisional=games < PROVISIONAL_GAMES,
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
    """Caller has an open transaction (see use_snapshot); `user` is an active player."""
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
    # One rank query for every speed the player qualifies in.
    above = await players_rated_above(
        session,
        {
            speed: row.rating
            for speed, row in stats.items()
            if row.wins + row.losses + row.draws >= 1
        },
    )
    ratings: list[SpeedStats] = []
    for speed in Speed:
        row = stats.get(speed)
        rating = row.rating if row else 1200
        wins, losses, draws = (row.wins, row.losses, row.draws) if row else (0, 0, 0)
        games = wins + losses + draws
        # Standard competition rank: one more than the qualifying players rated higher.
        rank = above[speed] + 1 if speed in above else None
        ratings.append(
            SpeedStats(
                speed=speed,
                rating=rating,
                games=games,
                wins=wins,
                losses=losses,
                draws=draws,
                peak=max(rating, peaks.get(speed, rating)),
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
                    opponent.is_active.label("opponent_active"),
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
                opponent_active=row["opponent_active"],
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
