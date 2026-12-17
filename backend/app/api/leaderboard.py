"""Public per-speed leaderboard. Signed-in viewers also get their own rank."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app.api.dependencies import OptionalUserDep, SecurityDep, SessionDep
from app.db.models import Speed
from app.schemas.profiles import LeaderboardPage
from app.services import profiles
from app.services.rate_limit import enforce_rate_limit


async def limit_public_reads(request: Request, session: SessionDep, security: SecurityDep) -> None:
    # Use the ASGI peer address, never a caller-supplied forwarding header (like board.py).
    address = request.client.host if request.client else "unknown"
    await enforce_rate_limit(session, security.throttle_key("public-read", address), 120, 60)


router = APIRouter(
    prefix="/api/v1/leaderboard",
    tags=["leaderboard"],
    dependencies=[Depends(limit_public_reads)],
)


@router.get("", response_model=LeaderboardPage)
async def leaderboard(
    session: SessionDep,
    viewer: OptionalUserDep,
    speed: Speed = Speed.BLITZ,
    page: Annotated[int, Query(ge=1, le=1000)] = 1,
) -> LeaderboardPage:
    return await profiles.leaderboard(session, speed, page, viewer)
