"""Public player profiles and rating history (never email or private games)."""

from fastapi import APIRouter, Depends, HTTPException

from app.api.dependencies import OptionalUserDep, SessionDep
from app.api.leaderboard import limit_public_reads
from app.db.models import Speed
from app.schemas.profiles import PublicProfile, RatingHistory
from app.services import profiles

router = APIRouter(
    prefix="/api/v1/users",
    tags=["players"],
    dependencies=[Depends(limit_public_reads)],
)
NOT_FOUND = "Player not found"


@router.get("/{username}", response_model=PublicProfile)
async def player_profile(
    username: str, session: SessionDep, viewer: OptionalUserDep
) -> PublicProfile:
    async with session.begin():
        # Stats, ranks and recent games all read from one snapshot.
        await profiles.use_snapshot(session)
        user = await profiles.find_player(session, username)
        if user is None:
            raise HTTPException(404, NOT_FOUND)
        return await profiles.profile(session, user, viewer)


@router.get("/{username}/rating-history", response_model=RatingHistory)
async def player_rating_history(
    username: str, session: SessionDep, speed: Speed = Speed.BLITZ
) -> RatingHistory:
    async with session.begin():
        user = await profiles.find_player(session, username)
        if user is None:
            raise HTTPException(404, NOT_FOUND)
        return await profiles.rating_history(session, user.id, speed)
