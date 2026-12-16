"""Room creation and participant-only WebSocket play."""

import asyncio
import json
import logging
import time
from typing import Annotated, Any, Literal
from uuid import UUID

from anyio import CancelScope, move_on_after
from fastapi import APIRouter, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import SecurityDep, SessionDep, UserDep, session_user
from app.chess import ChessError
from app.db.models import Game, GameKind, TimeControl, User
from app.db.session import Database
from app.services import presence
from app.services.chat import messages_after, post_message
from app.services.clocks import PRESETS, database_now, new_timed_game
from app.services.computer import ComputerPlayer, computer_turn
from app.services.games import (
    GAME_ENDED,
    draw,
    locked_game,
    play,
    rematch,
    rematch_creates,
    resign,
    settle_due_flag,
    snapshot,
)
from app.services.notifications import GameNotifications
from app.services.rate_limit import enforce_rate_limit
from app.services.security import AuthError, Security

router = APIRouter(prefix="/api/v1/games", tags=["games"])
logger = logging.getLogger(__name__)


async def _cancel_tasks(*tasks: asyncio.Task[Any]) -> None:
    # TestClient (and other AnyIO callers) can cancel us while gather is draining
    # a mixture of pending and already-cancelled children. Shield that drain so
    # gather cannot replace the caller's cancellation with a child's bare one.
    # Cancellation of the handler itself still propagates outside this scope.
    with CancelScope(shield=True):
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


class CreateGame(BaseModel):
    model_config = ConfigDict(extra="forbid")
    opponent: Annotated[str, Field(pattern=r"^[a-z0-9_]{3,24}$")]
    time_control: TimeControl = TimeControl.RAPID_10


class CreateComputerGame(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    level: Annotated[int, Field(ge=1, le=3)]
    color: Literal["w", "b"] = "w"


class MoveMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["move"]
    version: Annotated[int, Field(ge=0)]
    request_id: UUID
    uci: Annotated[str, Field(pattern=r"^[a-h][1-8][a-h][1-8][qrbn]?$")]


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["chat"]
    request_id: UUID
    text: str


class DrawMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["draw"]
    action: Literal["offer", "accept", "decline"]


class ResignMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["resign"]


class RematchMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["rematch"]
    action: Literal["offer", "accept", "decline", "cancel"]


type ClientMessage = Annotated[
    MoveMessage | ChatMessage | DrawMessage | ResignMessage | RematchMessage,
    Field(discriminator="type"),
]
CLIENT_MESSAGE = TypeAdapter[ClientMessage](ClientMessage)
ERROR_CODES = {403: "forbidden", 404: "not_found", 409: "conflict", 429: "rate_limited"}


def error_frame(exc: Exception) -> dict[str, str]:
    if isinstance(exc, HTTPException):
        code = "ended" if exc.detail == GAME_ENDED else ERROR_CODES.get(exc.status_code, "invalid")
        return {"type": "error", "code": code, "message": str(exc.detail)}
    if isinstance(exc, ChessError):
        return {"type": "error", "code": "invalid", "message": "Invalid or illegal move"}
    return {"type": "error", "code": "invalid", "message": "Invalid message"}


async def act(
    session: AsyncSession,
    security: Security,
    database: Database,
    game_id: UUID,
    user_id: UUID,
    message: ClientMessage,
) -> None:
    """Apply one client frame. Rate limits open their own transactions, so charge them
    before taking the game lock; a due flag wins over a game-ending action."""
    charges: list[tuple[str, UUID, int, int]] = []
    if isinstance(message, ChatMessage):
        charges.append(("chat", user_id, 5, 10))
    elif isinstance(message, DrawMessage | RematchMessage):
        charges.append(("game-action", user_id, 20, 60))
    if isinstance(message, RematchMessage) and message.action in ("accept", "offer"):
        # Unlocked pre-read: charge both players only when this frame would create a game.
        # rematch() rechecks under the write lock and returns unchanged if one exists.
        async with session.begin():
            game = await session.scalar(select(Game).where(Game.id == game_id))
            if game is not None and rematch_creates(game, user_id):
                charges.extend(
                    ("create-game", player, 10, 3600)
                    for player in (game.white_user_id, game.black_user_id)
                    if player is not None
                )
    for scope, identifier, limit, window in charges:
        await enforce_rate_limit(
            session, security.throttle_key(scope, str(identifier)), limit, window
        )
    flagged = False
    async with session.begin():
        game = await locked_game(session, game_id, user_id, write=True)
        if isinstance(message, MoveMessage):
            await play(
                session,
                game,
                user_id,
                message.version,
                message.request_id,
                message.uci,
                cache=database.game_engines,
            )
            return
        now = await database_now(session)
        if isinstance(message, ChatMessage):
            await post_message(session, game, user_id, message.request_id, message.text, now)
        elif isinstance(message, RematchMessage):
            await rematch(session, game, user_id, message.action, now)
        elif await settle_due_flag(session, game, now):
            flagged = True
        elif isinstance(message, DrawMessage):
            await draw(session, game, user_id, message.action, now)
        else:
            await resign(session, game, user_id, now)
    if flagged:
        raise HTTPException(409, GAME_ENDED)


@router.post("", status_code=201)
async def create_game(
    data: CreateGame, user: UserDep, session: SessionDep, security: SecurityDep
) -> dict[str, str]:
    await enforce_rate_limit(session, security.throttle_key("create-game", str(user.id)), 10, 3600)
    async with session.begin():
        opponent = await session.scalar(
            select(User).where(User.username == data.opponent, User.is_active.is_(True))
        )
        if opponent is None or opponent.id == user.id:
            raise HTTPException(422, "Choose another registered player")
        now = await database_now(session)
        game = new_timed_game(user.id, opponent.id, data.time_control, now, rated=False)
        session.add(game)
        await session.flush()
        return {"id": str(game.id)}


@router.post("/computer", status_code=201)
async def create_computer_game(
    data: CreateComputerGame, user: UserDep, session: SessionDep, security: SecurityDep
) -> dict[str, str]:
    await enforce_rate_limit(session, security.throttle_key("create-game", str(user.id)), 10, 3600)
    # Untimed games still require valid balances and speed. Both timestamps
    # stay null, so these balances never run and PGN exports no time control.
    initial, increment, speed = PRESETS[TimeControl.RAPID_10]
    async with session.begin():
        game = Game(
            kind=GameKind.COMPUTER,
            white_user_id=user.id if data.color == "w" else None,
            black_user_id=user.id if data.color == "b" else None,
            ai_level=data.level,
            rated=False,
            speed=speed,
            initial_time_ms=initial,
            increment_ms=increment,
            white_remaining_ms=initial,
            black_remaining_ms=initial,
        )
        session.add(game)
        await session.flush()
        return {"id": str(game.id)}


@router.get("/{game_id}/ticket")
async def socket_ticket(
    game_id: UUID,
    request: Request,
    response: Response,
    user: UserDep,
    session: SessionDep,
    security: SecurityDep,
) -> dict[str, str]:
    await enforce_rate_limit(session, security.throttle_key("game-ticket", str(user.id)), 60, 60)
    async with session.begin():
        await locked_game(session, game_id, user.id)
    # Reuse the short-lived access credential, sent only in the first WS frame.
    # No token in URLs, logs, localStorage, or new refresh-session semantics.
    response.headers["Cache-Control"] = "no-store"
    return {"token": request.headers["authorization"].split(" ", 1)[1]}


@router.websocket("/{game_id}/ws")
async def game_socket(ws: WebSocket, game_id: UUID) -> None:
    security: Security = ws.app.state.security
    database: Database = ws.app.state.database
    slots: dict[str, int] = ws.app.state.game_connections
    key: str | None = None
    accepted = False
    notifications: GameNotifications = ws.app.state.game_notifications
    computer: ComputerPlayer = ws.app.state.computer_player
    changed: asyncio.Event | None = None
    receive_task: asyncio.Task[str] | None = None
    wake_task: asyncio.Task[bool] | None = None
    refresh_task: asyncio.Task[None] | None = None
    connection_id: UUID | None = None
    user_id: UUID | None = None

    async def send(data: dict[str, Any]) -> None:
        async with asyncio.timeout(5):
            await ws.send_json(data)

    async def receive_text() -> str:
        message = await ws.receive()
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message.get("code", 1000))
        value = message.get("text")
        if not isinstance(value, str):
            raise ValueError("Text messages required")
        return value

    try:
        if ws.headers.get("origin") not in security.settings.cors_origins:
            await ws.close(code=1008)
            return
        if sum(slots.values()) >= 128:
            await ws.close(code=1013)
            return
        key = "pending"
        slots[key] = slots.get(key, 0) + 1
        async with database.sessions() as session:
            address = ws.client.host if ws.client else "unknown"
            await enforce_rate_limit(session, security.throttle_key("ws-open", address), 60, 60)
        await ws.accept()
        accepted = True
        async with asyncio.timeout(5):
            raw = await receive_text()
        if len(raw) > 5000:
            raise ValueError("Oversized authentication frame")
        auth = json.loads(raw)
        if (
            not isinstance(auth, dict)
            or set(auth) != {"type", "token"}
            or auth["type"] != "auth"
            or not isinstance(auth["token"], str)
        ):
            raise ValueError("Invalid authentication frame")
        claims = security.decode(auth["token"], "access")
        async with database.sessions() as session:
            user = await session_user(session, claims)
        user_key = str(user.id)
        if slots.get(user_key, 0) >= 4:
            await ws.close(code=1013)
            return
        slots[key] -= 1
        if slots[key] == 0:
            del slots[key]
        key = user_key
        slots[key] = slots.get(key, 0) + 1
        # Send state when either counter changes; an error resets both.
        sent: tuple[int, int] = (-1, -1)
        sent_chat_id = 0
        heartbeat = time.monotonic()
        changed = notifications.subscribe(game_id)
        # The only presence work on the socket's path; refreshes run in their own task.
        user_id = user.id
        connection_id = await presence.join(database, notifications, game_id, user_id)
        if connection_id is not None:
            refresh_task = asyncio.create_task(presence.keep_alive(database, connection_id))
        receive_task = asyncio.create_task(receive_text())
        while True:
            # Clear before reading: a commit during the read must wake the next pass.
            changed.clear()
            async with database.sessions() as session:
                user = await session_user(session, claims)
                async with session.begin():
                    game = await locked_game(session, game_id, user.id)
                    turn = computer_turn(game)
                    counters = (game.version, game.activity_version)
                    state = (
                        await snapshot(
                            session,
                            game,
                            user.id,
                            forfeit_grace_seconds=security.settings.forfeit_grace_seconds,
                            clock_started_at=database.clock_started_at,
                        )
                        if counters != sent or time.monotonic() - heartbeat >= 15
                        else None
                    )
                    chat = (
                        await messages_after(session, game, sent_chat_id)
                        if counters != sent and game.kind == GameKind.MULTIPLAYER
                        else []
                    )
            if state is not None:
                await send(state)
                sent = counters
            if chat:
                await send({"type": "chat", "messages": chat})
                sent_chat_id = chat[-1]["id"]
            # The initial sync handles playing Black and reconnects. Retry
            # on the regular poll even if saturation left the version unchanged.
            if turn is not None:
                computer.schedule(turn)
            if time.monotonic() - heartbeat >= 15:
                await send({"type": "heartbeat"})
                heartbeat = time.monotonic()
            wake_task = asyncio.create_task(changed.wait())
            done, _ = await asyncio.wait(
                {receive_task, wake_task}, timeout=5, return_when=asyncio.FIRST_COMPLETED
            )
            await _cancel_tasks(wake_task)
            wake_task = None
            if receive_task not in done:
                continue
            raw = receive_task.result()
            receive_task = asyncio.create_task(receive_text())
            if len(raw.encode()) > 1024:
                raise ValueError("Oversized message")
            async with database.sessions() as session:
                await enforce_rate_limit(
                    session, security.throttle_key("ws-message", user_key), 120, 60
                )
                # Revalidate before every write, including after waiting for a frame.
                user = await session_user(session, claims)
                try:
                    message = CLIENT_MESSAGE.validate_json(raw)
                    await act(session, security, database, game_id, user.id, message)
                    notifications.notify(game_id)
                except (ValidationError, ChessError, HTTPException) as exc:
                    await send(error_frame(exc))
                sent = (-1, -1)
    except WebSocketDisconnect:
        pass
    except AuthError:
        if accepted:
            await ws.close(code=4401)
    except HTTPException as exc:
        if accepted:
            await send(error_frame(exc))
        await ws.close(code=1008)
    except (ValueError, TimeoutError):
        await ws.close(code=1008)
    except SQLAlchemyError:
        logger.warning("Game database operation unavailable")
        await ws.close(code=1013)
    finally:
        if changed is not None:
            notifications.unsubscribe(game_id, changed)
        # Release synchronous accounting even if the server cancels this handler
        # again during asynchronous teardown.
        if key is not None:
            slots[key] -= 1
            if slots[key] == 0:
                del slots[key]
        await _cancel_tasks(
            *(task for task in (receive_task, wake_task, refresh_task) if task is not None)
        )
        if connection_id is not None and user_id is not None:
            await _leave(database, notifications, game_id, user_id, connection_id)


async def _leave(
    database: Database,
    notifications: GameNotifications,
    game_id: UUID,
    user_id: UUID,
    connection_id: UUID,
) -> None:
    """Shielded so a cancelled handler still records the departure; never raises."""
    with move_on_after(2, shield=True) as scope:
        try:
            await presence.leave(database, notifications, game_id, user_id, connection_id)
        except Exception:
            logger.warning("Presence cleanup failed")
    if scope.cancelled_caught:
        logger.warning("Presence cleanup timed out")
