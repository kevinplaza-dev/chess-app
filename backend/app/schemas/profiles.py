"""Public leaderboard and profile responses. These never include email."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from app.db.models import Speed


class LeaderboardRow(BaseModel):
    rank: int
    username: str
    avatar_key: str | None
    rating: int
    games: int
    wins: int
    losses: int
    draws: int
    provisional: bool


class LeaderboardMe(BaseModel):
    rank: int
    page: int | None  # None when the row is past the last page the API serves
    rating: int
    games: int
    provisional: bool


class LeaderboardPage(BaseModel):
    speed: Speed
    page: int
    page_size: int
    total: int
    has_more: bool
    items: list[LeaderboardRow]
    me: LeaderboardMe | None


class SpeedStats(BaseModel):
    speed: Speed
    rating: int
    games: int
    wins: int
    losses: int
    draws: int
    peak: int
    rank: int | None
    provisional: bool


class RecentGame(BaseModel):
    id: UUID
    speed: Speed
    time_control: str | None
    color: Literal["white", "black"]
    opponent: str
    opponent_avatar_key: str | None
    # False once the opponent deactivated: the name stays, but their profile is a 404.
    opponent_active: bool
    result: str
    outcome: Literal["win", "loss", "draw"]
    termination: str | None
    rating_before: int
    rating_after: int
    ended_at: datetime
    viewer_can_replay: bool


class PublicProfile(BaseModel):
    username: str
    avatar_key: str | None
    created_at: datetime
    is_me: bool
    ratings: list[SpeedStats]
    recent_games: list[RecentGame]


class RatingPoint(BaseModel):
    at: datetime
    rating: int
    game_id: UUID


class RatingHistory(BaseModel):
    speed: Speed
    points: list[RatingPoint]
