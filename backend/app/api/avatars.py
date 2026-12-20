"""Avatar upload, removal and public download."""

from functools import partial

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import select
from starlette.datastructures import UploadFile

from app.api.dependencies import SecurityDep, SessionDep, UserDep, client_address
from app.db.models import User, UserAvatar
from app.schemas.auth import UserResponse
from app.services.auth import user_response
from app.services.avatars import (
    AvatarError,
    AvatarTooLarge,
    avatar_key,
    delete_avatar,
    process_avatar,
    save_avatar,
)
from app.services.rate_limit import enforce_rate_limit

router = APIRouter(prefix="/api/v1/users", tags=["avatars"])

AVATAR_READS_PER_MINUTE = 600
AVATAR_REMOVALS_PER_HOUR = 30

# The bytes come from our own encoder; these headers are a second line of defence.
AVATAR_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": 'inline; filename="avatar.webp"',
}


NO_FILE = "Choose an image to upload."
# Documents the multipart body that the upload route parses by hand.
UPLOAD_BODY = {
    "requestBody": {
        "required": True,
        "content": {
            "multipart/form-data": {
                "schema": {
                    "type": "object",
                    "required": ["file"],
                    "properties": {"file": {"type": "string", "format": "binary"}},
                }
            }
        },
    }
}


# The /me routes are declared before any /{username} route so "me" is never a username.
@router.post("/me/avatar", response_model=UserResponse, openapi_extra=UPLOAD_BODY)
async def upload_avatar(
    request: Request, user: UserDep, session: SessionDep, security: SecurityDep
) -> UserResponse:
    # The body is parsed here, not as a File() parameter, so anonymous and rate-limited
    # requests are refused before any multipart parsing or temp-file spooling.
    await enforce_rate_limit(session, security.throttle_key("avatar-user", str(user.id)), 10, 3600)
    max_bytes: int = security.settings.avatar_max_bytes
    # One file part and at most one small plain field. max_part_size limits plain fields
    # only (file parts are spooled), and the middleware already capped the whole body.
    async with request.form(max_files=1, max_fields=1, max_part_size=1024) as form:
        file = form.get("file")
        if not isinstance(file, UploadFile):
            raise HTTPException(400, NO_FILE)
        # Read one byte more than allowed to detect overflow.
        data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(413, AvatarTooLarge().message)
    # Decoding is CPU-bound: run it in a thread, one at a time to bound memory.
    limiter: CapacityLimiter = request.app.state.avatar_limiter
    try:
        webp = await to_thread.run_sync(
            partial(process_avatar, data, max_bytes=max_bytes), limiter=limiter
        )
    except AvatarError as exc:
        raise HTTPException(exc.status_code, exc.message) from exc
    async with session.begin():
        user = await save_avatar(session, user, webp)
        return await user_response(session, user)


@router.delete("/me/avatar", response_model=UserResponse)
async def remove_avatar(user: UserDep, session: SessionDep, security: SecurityDep) -> UserResponse:
    # Its own budget, so a spent upload budget never stops a user removing a picture.
    key = security.throttle_key("avatar-remove", str(user.id))
    await enforce_rate_limit(session, key, AVATAR_REMOVALS_PER_HOUR, 3600)
    async with session.begin():
        user = await delete_avatar(session, user)
        return await user_response(session, user)


@router.get(
    "/{username}/avatar",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}}}, 304: {}, 404: {}},
)
async def get_avatar(
    username: str,
    request: Request,
    session: SessionDep,
    security: SecurityDep,
    v: str | None = None,
) -> Response:
    # Its own budget: a page of avatars must not spend the profile/leaderboard one.
    key = security.throttle_key("avatar-read", client_address(request))
    await enforce_rate_limit(session, key, AVATAR_READS_PER_MINUTE, 60)
    async with session.begin():
        # The key alone answers 404 and 304; the bytes are read only when they are sent.
        owner = (
            await session.execute(
                select(User.id, User.avatar_key).where(
                    User.username == username, User.is_active.is_(True)
                )
            )
        ).one_or_none()
        if owner is None or owner.avatar_key is None:
            raise HTTPException(404, "Avatar not found")
        if_none_match = request.headers.get("if-none-match", "")
        if f'"{owner.avatar_key}"' in if_none_match or if_none_match.strip() == "*":
            return Response(status_code=304, headers=avatar_headers(owner.avatar_key, v))
        content = await session.scalar(
            select(UserAvatar.content).where(UserAvatar.user_id == owner.id)
        )
    if content is None:  # removed between the two reads
        raise HTTPException(404, "Avatar not found")
    # Label the bytes with their own hash, so a racing upload can never be cached under
    # another image's key.
    headers = avatar_headers(avatar_key(content), v)
    return Response(content=content, media_type="image/webp", headers=headers)


def avatar_headers(key: str, v: str | None) -> dict[str, str]:
    return {
        **AVATAR_HEADERS,
        "ETag": f'"{key}"',
        # A matching ?v= names these exact bytes forever; anything else revalidates.
        # private: shared caches (CDN, proxy) never keep a copy that outlives a removal.
        "Cache-Control": (
            "private, max-age=31536000, immutable" if v == key else "private, no-cache"
        ),
    }
