from fastapi import APIRouter, Depends, Request, Response

from app.api.dependencies import (
    SecurityDep,
    SessionDep,
    UserDep,
    clear_refresh_cookie,
    client_address,
    refresh_cookie,
    require_csrf,
    set_refresh_cookie,
)
from app.schemas.auth import (
    AuthResponse,
    CsrfResponse,
    LoginRequest,
    MessageResponse,
    RegisterRequest,
    UserResponse,
)
from app.services import auth
from app.services.rate_limit import enforce_rate_limit

router = APIRouter(prefix="/api/v1/auth", tags=["authentication"])


@router.get("/csrf", response_model=CsrfResponse)
async def csrf(request: Request, security: SecurityDep) -> CsrfResponse:
    return CsrfResponse(csrf_token=security.csrf_token(refresh_cookie(request, security)))


@router.post(
    "/register", response_model=AuthResponse, status_code=201, dependencies=[Depends(require_csrf)]
)
async def register(
    data: RegisterRequest,
    request: Request,
    response: Response,
    session: SessionDep,
    security: SecurityDep,
) -> AuthResponse:
    ip_key = security.throttle_key("register", client_address(request))
    limit = security.settings.register_rate_limit_per_hour
    await enforce_rate_limit(session, ip_key, limit, 3600)
    issued = await auth.register(session, security, data, refresh_cookie(request, security))
    set_refresh_cookie(response, security, issued)
    return issued.response


@router.post("/login", response_model=AuthResponse, dependencies=[Depends(require_csrf)])
async def login(
    data: LoginRequest,
    request: Request,
    response: Response,
    session: SessionDep,
    security: SecurityDep,
) -> AuthResponse:
    address = client_address(request)
    await enforce_rate_limit(session, security.throttle_key("login", address), 30, 60)
    # Keyed by address too, so one sender cannot lock the owner out; the looser
    # per-email limit across all addresses still caps distributed guessing.
    pair_key = security.throttle_key("email-address", f"{address} {data.email}")
    await enforce_rate_limit(session, pair_key, 10, 300)
    await enforce_rate_limit(session, security.throttle_key("email", str(data.email)), 100, 900)
    issued = await auth.login(session, security, data, refresh_cookie(request, security))
    set_refresh_cookie(response, security, issued)
    return issued.response


@router.post("/refresh", response_model=AuthResponse, dependencies=[Depends(require_csrf)])
async def refresh(
    request: Request,
    response: Response,
    session: SessionDep,
    security: SecurityDep,
) -> AuthResponse:
    ip_key = security.throttle_key("refresh", client_address(request))
    await enforce_rate_limit(session, ip_key, 120, 60)
    issued = await auth.refresh(session, security, refresh_cookie(request, security))
    set_refresh_cookie(response, security, issued)
    return issued.response


@router.post("/logout", response_model=MessageResponse, dependencies=[Depends(require_csrf)])
async def logout(
    request: Request,
    response: Response,
    session: SessionDep,
    security: SecurityDep,
) -> MessageResponse:
    await auth.logout(session, security, refresh_cookie(request, security))
    clear_refresh_cookie(response, security)
    return MessageResponse(message="Signed out")


@router.get("/me", response_model=UserResponse)
async def me(user: UserDep, session: SessionDep) -> UserResponse:
    async with session.begin():
        return await auth.user_response(session, user)
