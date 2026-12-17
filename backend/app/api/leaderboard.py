"""Public per-speed leaderboard. Signed-in viewers also get their own rank."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app.api.dependencies import OptionalUserDep, SecurityDep, SessionDep
from app.db.models import Speed
from app.schemas.profiles import LeaderboardPage
from app.services import profiles
from app.services.rate_limit import enforce_rate_limit

PUBLIC_READS_PER_MINUTE = 600


async def limit_public_reads(request: Request, session: SessionDep, security: SecurityDep) -> None:
    # Use the ASGI peer address, never a caller-supplied forwarding header (like board.py).
    # uvicorn runs with --no-proxy-headers, so behind nginx/Render every visitor shares the
    # proxy's address and this budget is effectively site-wide, hence the generous limit.
    # TODO(Phase 14): trust the proxy (--forwarded-allow-ips) and restore a per-client limit.
    address = request.client.host if request.client else "unknown"
    key = security.throttle_key("public-read", address)
    await enforce_rate_limit(session, key, PUBLIC_READS_PER_MINUTE, 60)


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
    page: Annotated[int, Query(ge=1, le=profiles.MAX_PAGE)] = 1,
) -> LeaderboardPage:
    return await profiles.leaderboard(session, speed, page, viewer)
