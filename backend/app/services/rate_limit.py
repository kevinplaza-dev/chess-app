import math
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import case, delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AuthThrottle
from app.services.security import utc_now

TOO_MANY_ATTEMPTS = "Too many attempts. Please try again later."


async def enforce_rate_limit(
    session: AsyncSession, key: str, limit: int, window_seconds: int
) -> None:
    """Count one attempt in its own short transaction."""
    now = utc_now()
    async with session.begin():
        retry_after = await _record_attempt(session, key, limit, window_seconds)
        stale = (
            select(AuthThrottle.key)
            .where(AuthThrottle.expires_at < now - timedelta(days=1))
            .order_by(AuthThrottle.expires_at)
            .limit(100)
            .with_for_update(skip_locked=True)
        )
        await session.execute(delete(AuthThrottle).where(AuthThrottle.key.in_(stale)))
    _check_limit(retry_after)


async def charge_limit(
    session: AsyncSession,
    key: str,
    limit: int,
    window_seconds: int,
    detail: str = TOO_MANY_ATTEMPTS,
) -> None:
    """Count one attempt inside the caller's transaction; a refusal rolls it back with it."""
    _check_limit(await _record_attempt(session, key, limit, window_seconds), detail)


async def _record_attempt(
    session: AsyncSession, key: str, limit: int, window_seconds: int
) -> int | None:
    """Seconds until the window resets when this attempt is over the limit, else None."""
    now = utc_now()
    expires = now + timedelta(seconds=window_seconds)
    expired = AuthThrottle.expires_at <= now
    statement = (
        insert(AuthThrottle)
        .values(key=key, attempts=1, expires_at=expires)
        .on_conflict_do_update(
            index_elements=[AuthThrottle.key],
            set_={
                "attempts": case((expired, 1), else_=AuthThrottle.attempts + 1),
                "expires_at": case((expired, expires), else_=AuthThrottle.expires_at),
            },
        )
        .returning(AuthThrottle.attempts, AuthThrottle.expires_at)
    )
    attempts, deadline = (await session.execute(statement)).one()
    if attempts <= limit:
        return None
    seconds: float = (deadline - now).total_seconds()
    return max(1, math.ceil(seconds))


def _check_limit(retry_after: int | None, detail: str = TOO_MANY_ATTEMPTS) -> None:
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail=detail,
            headers={"Retry-After": str(retry_after)},
        )
