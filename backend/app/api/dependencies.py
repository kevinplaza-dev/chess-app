from datetime import UTC
from ipaddress import IPv6Address, ip_address, ip_network
from typing import Annotated, Any, cast

from fastapi import Depends, Header, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import HTTPConnection

from app.db.models import RefreshSession, User
from app.db.session import get_session
from app.services.auth import IssuedSession
from app.services.security import AuthError, Claims, Security, utc_now

SessionDep = Annotated[AsyncSession, Depends(get_session)]
bearer = HTTPBearer(auto_error=False)


def get_security(request: Request) -> Security:
    return cast(Security, request.app.state.security)


SecurityDep = Annotated[Security, Depends(get_security)]


def client_address(conn: HTTPConnection) -> str:
    """The caller's address for rate limiting, for both HTTP requests and WebSockets.

    The ASGI client, which ProxyHeadersMiddleware (app.main) rewrites only for a peer
    listed in TRUSTED_PROXY_IPS. An IPv6 client counts as its /64, which one host
    usually controls whole."""
    host = conn.client.host if conn.client else "unknown"
    try:
        address = ip_address(host)
    except ValueError:
        return host
    if isinstance(address, IPv6Address):
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        return str(ip_network(f"{address}/64", strict=False))
    return host


def refresh_cookie(request: Request, security: Security) -> str:
    value = request.cookies.get(security.settings.refresh_cookie_name, "")
    return value if len(value) <= 4096 else ""


def _cookie_flags(security: Security) -> dict[str, Any]:
    # Setting and clearing must use the same attributes, or logout fails to clear the cookie.
    return {
        "path": "/",
        "secure": security.settings.secure_cookies,
        "httponly": True,
        "samesite": "lax",
    }


def set_refresh_cookie(response: Response, security: Security, issued: IssuedSession) -> None:
    response.set_cookie(
        key=security.settings.refresh_cookie_name,
        value=issued.refresh_token,
        max_age=max(0, int((issued.expires_at - utc_now()).total_seconds())),
        expires=issued.expires_at.astimezone(UTC),
        **_cookie_flags(security),
    )


def clear_refresh_cookie(response: Response, security: Security) -> None:
    response.delete_cookie(security.settings.refresh_cookie_name, **_cookie_flags(security))


def require_csrf(
    request: Request,
    security: SecurityDep,
    csrf: Annotated[str | None, Header(alias="X-CSRF-Token")] = None,
) -> None:
    if request.headers.get("origin") not in security.settings.cors_origins:
        raise AuthError(403, "Request origin is not allowed.")
    security.verify_csrf(csrf or "", refresh_cookie(request, security))


def access_claims(
    security: SecurityDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> Claims:
    if credentials is None:
        raise AuthError(401, "Authentication required")
    return security.decode(credentials.credentials, "access")


AccessDep = Annotated[Claims, Depends(access_claims)]


async def session_user(session: SessionDep, claims: AccessDep) -> User:
    """Revalidate a previously authenticated socket without extending its session."""
    async with session.begin():
        return await load_session_user(session, claims)


async def load_session_user(session: AsyncSession, claims: Claims, *, lock: bool = False) -> User:
    """Validate the session inside a transaction the caller already owns."""
    statement = (
        select(User)
        .join(RefreshSession, RefreshSession.user_id == User.id)
        .where(
            User.id == claims.sub,
            User.is_active.is_(True),
            RefreshSession.id == claims.sid,
            RefreshSession.family_id == claims.sid,
            RefreshSession.revoked_at.is_(None),
            RefreshSession.expires_at > func.clock_timestamp(),
        )
    )
    if lock:
        statement = statement.with_for_update(read=True, of=(User, RefreshSession))
    user = await session.scalar(statement)
    if user is None:
        raise AuthError(401, "Authentication required")
    return user


UserDep = Annotated[User, Depends(session_user)]


async def optional_user(
    session: SessionDep,
    security: SecurityDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> User | None:
    """The signed-in viewer of a public page, or None. Never raises 401:
    a missing, malformed, expired or revoked token just means "anonymous"."""
    try:
        return await session_user(session, access_claims(security, credentials))
    except AuthError:
        return None


OptionalUserDep = Annotated[User | None, Depends(optional_user)]
