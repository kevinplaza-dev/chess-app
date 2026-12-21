import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Literal

from anyio import CapacityLimiter
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.api.auth import router as auth_router
from app.api.avatars import router as avatars_router
from app.api.board import router as board_router
from app.api.dependencies import SessionDep, clear_refresh_cookie
from app.api.games import router as games_router
from app.api.history import router as history_router
from app.api.leaderboard import router as leaderboard_router
from app.api.matchmaking import router as matchmaking_router
from app.api.players import router as players_router
from app.api.watch import router as watch_router
from app.config import Settings, get_settings
from app.db.session import Database
from app.middleware import SecurityHeadersMiddleware, add_security_headers, is_api_path
from app.services.clocks import clock_worker
from app.services.computer import ComputerPlayer
from app.services.notifications import GameNotifications
from app.services.security import AuthError, Security

logger = logging.getLogger(__name__)


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        database = Database(settings)
        application.state.database = database
        application.state.game_connections = {}
        application.state.spectator_connections = 0
        application.state.pgn_limiter = CapacityLimiter(2)
        application.state.avatar_limiter = CapacityLimiter(1)
        tasks: list[asyncio.Task[None]] = []
        notifications = GameNotifications()
        application.state.game_notifications = notifications
        computer = ComputerPlayer(database, notifications)
        application.state.computer_player = computer
        try:
            security = Security(settings)
            await security.initialize()
            application.state.security = security
            tasks.append(
                asyncio.create_task(notifications.listen(settings.database_url.get_secret_value()))
            )
            tasks.append(asyncio.create_task(clock_worker(database, notifications)))
            if settings.app_env != "test":  # Most tests never search; skip a process per app.
                tasks.append(asyncio.create_task(computer.warm()))
            yield
        finally:
            await computer.close()
            for task in tasks:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
            await database.close()

    application = FastAPI(
        title="Chess API",
        version="0.2.1",
        lifespan=lifespan,
        docs_url=None if settings.app_env == "production" else "/docs",
        redoc_url=None,
        openapi_url=None if settings.app_env == "production" else "/openapi.json",
    )
    application.add_middleware(
        SecurityHeadersMiddleware, avatar_max_bytes=settings.avatar_max_bytes
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token"],
    )
    # Outermost, so every reader of the client address (rate limits, uvicorn's access
    # log) sees the same one: the right-most X-Forwarded-For hop that is not trusted.
    application.add_middleware(ProxyHeadersMiddleware, trusted_hosts=settings.trusted_proxy_ips)
    application.include_router(auth_router)
    application.include_router(board_router)
    application.include_router(games_router)
    application.include_router(matchmaking_router)
    application.include_router(history_router)
    application.include_router(watch_router)
    application.include_router(avatars_router)
    application.include_router(leaderboard_router)
    application.include_router(players_router)

    @application.exception_handler(AuthError)
    async def authentication_error(request: Request, exc: AuthError) -> JSONResponse:
        response = JSONResponse({"detail": exc.detail}, status_code=exc.status)
        if exc.status == 401:
            response.headers["WWW-Authenticate"] = "Bearer"
        if exc.clear_cookie:
            clear_refresh_cookie(response, request.app.state.security)
        return response

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Pydantic's default errors include input values, including passwords.
        errors = [
            {"loc": error["loc"], "msg": error["msg"], "type": error["type"]}
            for error in exc.errors()
        ]
        return JSONResponse({"detail": errors}, status_code=422)

    @application.exception_handler(SQLAlchemyError)
    async def database_error(request: Request, exc: SQLAlchemyError) -> JSONResponse:
        logger.warning("Database operation failed (%s)", type(exc).__name__)
        return JSONResponse({"detail": "Service temporarily unavailable"}, status_code=503)

    @application.exception_handler(Exception)
    async def unhandled_error(request: Request, exc: Exception) -> PlainTextResponse:
        # Starlette answers this from ServerErrorMiddleware, outside every added
        # middleware, so the security headers are added here. Same body as
        # Starlette's default; the exception is still re-raised for the server log.
        response = PlainTextResponse("Internal Server Error", status_code=500)
        add_security_headers(response.headers, is_api_path(request.url.path))
        return response

    @application.get("/health/live", response_model=HealthResponse, tags=["health"])
    async def live() -> HealthResponse:
        return HealthResponse()

    @application.get("/health/ready", response_model=HealthResponse, tags=["health"])
    async def ready(session: SessionDep) -> HealthResponse:
        try:
            async with asyncio.timeout(3):
                await session.execute(text("SELECT 1"))
        except (SQLAlchemyError, TimeoutError) as exc:
            logger.warning("Database readiness check failed")
            raise HTTPException(503, "Database unavailable") from exc
        return HealthResponse()

    return application
