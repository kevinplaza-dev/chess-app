"""Avatar upload, removal and public download."""

from functools import partial
from typing import Annotated

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, File, HTTPException, Request, Response, UploadFile
from sqlalchemy import select

from app.api.dependencies import SecurityDep, SessionDep, UserDep
from app.db.models import User, UserAvatar
from app.schemas.auth import UserResponse
from app.services.auth import user_response
from app.services.avatars import (
    AvatarError,
    AvatarTooLarge,
    delete_avatar,
    process_avatar,
    save_avatar,
)
from app.services.rate_limit import enforce_rate_limit

router = APIRouter(prefix="/api/v1/users", tags=["avatars"])

# The bytes come from our own encoder; these headers are a second line of defence.
AVATAR_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": 'inline; filename="avatar.webp"',
}


# The /me routes are declared before any /{username} route so "me" is never a username.
@router.post("/me/avatar", response_model=UserResponse)
async def upload_avatar(
    request: Request,
    user: UserDep,
    session: SessionDep,
    security: SecurityDep,
    file: Annotated[UploadFile, File()],
) -> UserResponse:
    await enforce_rate_limit(session, security.throttle_key("avatar-user", str(user.id)), 10, 3600)
    max_bytes: int = security.settings.avatar_max_bytes
    # The middleware already capped the whole body; read one byte more to detect overflow.
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(413, AvatarTooLarge().message)
    # Decoding is CPU-bound: run it in a thread, at most two at a time to bound memory.
    limiter: CapacityLimiter = request.app.state.avatar_limiter
    try:
        webp = await to_thread.run_sync(
            partial(process_avatar, data, max_bytes=max_bytes), limiter=limiter
        )
    except AvatarError as exc:
        raise HTTPException(exc.status_code, exc.message) from exc
    async with session.begin():
        await save_avatar(session, user, webp)
        return await user_response(session, user)


@router.delete("/me/avatar", response_model=UserResponse)
async def remove_avatar(user: UserDep, session: SessionDep) -> UserResponse:
    async with session.begin():
        await delete_avatar(session, user)
        return await user_response(session, user)


@router.get(
    "/{username}/avatar",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}}}, 304: {}, 404: {}},
)
async def get_avatar(
    username: str, request: Request, session: SessionDep, v: str | None = None
) -> Response:
    async with session.begin():
        row = (
            await session.execute(
                select(User.avatar_key, UserAvatar.content)
                .join(UserAvatar, UserAvatar.user_id == User.id)
                .where(User.username == username, User.is_active.is_(True))
            )
        ).one_or_none()
    if row is None or row.avatar_key is None:
        raise HTTPException(404, "Avatar not found")
    key: str = row.avatar_key
    headers = {
        **AVATAR_HEADERS,
        "ETag": f'"{key}"',
        # A matching ?v= names these exact bytes forever; anything else revalidates.
        "Cache-Control": "public, max-age=31536000, immutable" if v == key else "no-cache",
    }
    if_none_match = request.headers.get("if-none-match", "")
    if f'"{key}"' in if_none_match or if_none_match.strip() == "*":
        return Response(status_code=304, headers=headers)
    return Response(content=row.content, media_type="image/webp", headers=headers)
