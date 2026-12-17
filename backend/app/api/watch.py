"""Watch links and the read-only spectator socket. Nothing here writes game state
except the players' own link management."""

import asyncio
import hashlib
import json
import logging
import secrets
import time
from hmac import compare_digest
from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import Message

from app.api.dependencies import SecurityDep, SessionDep, UserDep, session_user
from app.api.games import _cancel_tasks
from app.db.models import Game, GameStatus
from app.db.session import Database
from app.services.clocks import database_now
from app.services.games import locked_game, public_state, touch_activity
from app.services.notifications import GameNotifications
from app.services.rate_limit import enforce_rate_limit
from app.services.security import AuthError, Security

router = APIRouter(prefix="/api/v1/games", tags=["watch"])
logger = logging.getLogger(__name__)

TOTAL_SOCKETS = 128
SPECTATOR_SOCKETS = 64
USER_SOCKETS = 4
# Spectators stay to see the result, then make room for others.
ENDED_GRACE_SECONDS = 60
# Unknown games and disabled links compare against this so every refusal costs the same.
_DUMMY_HASH = hashlib.sha256(secrets.token_bytes(32)).hexdigest()


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


async def _set_watch_key(
    request: Request,
    session: AsyncSession,
    security: Security,
    user_id: UUID,
    game_id: UUID,
    value: str | None,
) -> None:
    # Shares the draw/rematch budget; it opens its own transaction, so charge it first.
    await enforce_rate_limit(session, security.throttle_key("game-action", str(user_id)), 20, 60)
    async with session.begin():
        game = await locked_game(session, game_id, user_id, write=True)
        game.watch_key_hash = value
        # Same transaction as the change, so watchers recheck the hash at once.
        await touch_activity(session, game)
    notifications: GameNotifications = request.app.state.game_notifications
    notifications.notify(game_id)


@router.post("/{game_id}/watch-link", status_code=201)
async def create_watch_link(
    game_id: UUID,
    request: Request,
    response: Response,
    user: UserDep,
    session: SessionDep,
    security: SecurityDep,
) -> dict[str, str]:
    key = secrets.token_urlsafe(32)
    await _set_watch_key(request, session, security, user.id, game_id, key_hash(key))
    response.headers["Cache-Control"] = "no-store"
    return {"key": key}


@router.delete("/{game_id}/watch-link", status_code=204)
async def delete_watch_link(
    game_id: UUID, request: Request, user: UserDep, session: SessionDep, security: SecurityDep
) -> Response:
    await _set_watch_key(request, session, security, user.id, game_id, None)
    return Response(status_code=204)


@router.websocket("/{game_id}/watch")
async def watch_socket(ws: WebSocket, game_id: UUID) -> None:
    security: Security = ws.app.state.security
    database: Database = ws.app.state.database
    notifications: GameNotifications = ws.app.state.game_notifications
    # Shared with player sockets: per-user cap and the total.
    slots: dict[str, int] = ws.app.state.game_connections
    key: str | None = None
    counted = False
    accepted = False
    changed: asyncio.Event | None = None
    receive_task: asyncio.Task[Message] | None = None
    wake_task: asyncio.Task[bool] | None = None

    async def send(data: dict[str, Any]) -> None:
        async with asyncio.timeout(5):
            await ws.send_json(data)

    try:
        if ws.headers.get("origin") not in security.settings.cors_origins:
            await ws.close(code=1008)
            return
        if (
            sum(slots.values()) >= TOTAL_SOCKETS
            or ws.app.state.spectator_connections >= SPECTATOR_SOCKETS
        ):
            await ws.close(code=1013)
            return
        key = "pending"
        slots[key] = slots.get(key, 0) + 1
        ws.app.state.spectator_connections += 1
        counted = True
        async with database.sessions() as session:
            address = ws.client.host if ws.client else "unknown"
            await enforce_rate_limit(session, security.throttle_key("ws-open", address), 60, 60)
        await ws.accept()
        accepted = True
        async with asyncio.timeout(5):
            first = await ws.receive()
        if first["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(first.get("code", 1000))
        raw = first.get("text")
        if not isinstance(raw, str) or len(raw) > 5000:
            raise ValueError("Invalid authentication frame")
        auth = json.loads(raw)
        if (
            not isinstance(auth, dict)
            or set(auth) != {"type", "token", "watch_key"}
            or auth["type"] != "auth"
            or not isinstance(auth["token"], str)
            or not isinstance(auth["watch_key"], str)
        ):
            raise ValueError("Invalid authentication frame")
        claims = security.decode(auth["token"], "access")
        async with database.sessions() as session:
            await session_user(session, claims)
            # One lookup and one comparison whatever the outcome.
            async with session.begin():
                stored = await session.scalar(select(Game.watch_key_hash).where(Game.id == game_id))
        candidate = key_hash(auth["watch_key"])
        if not compare_digest(candidate, stored or _DUMMY_HASH) or stored is None:
            await ws.close(code=1008)
            return
        user_key = str(claims.sub)
        if slots.get(user_key, 0) >= USER_SOCKETS:
            await ws.close(code=1013)
            return
        slots[key] -= 1
        if slots[key] == 0:
            del slots[key]
        key = user_key
        slots[key] = slots.get(key, 0) + 1

        sent: tuple[int, int] = (-1, -1)
        heartbeat = time.monotonic()
        changed = notifications.subscribe(game_id)
        # Spectators never send after auth; any frame ends the socket.
        receive_task = asyncio.create_task(ws.receive())
        while True:
            changed.clear()
            closes_in: float | None = None
            counters: tuple[int, int] | None
            async with database.sessions() as session:
                await session_user(session, claims)
                async with session.begin():
                    # A consistent snapshot without row locks: never blocks moves or the sweep.
                    await session.execute(
                        text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                    )
                    game = await session.scalar(select(Game).where(Game.id == game_id))
                    # Rotated or turned off: drop the watcher before sending anything else.
                    if game is None or not compare_digest(
                        game.watch_key_hash or _DUMMY_HASH, candidate
                    ):
                        counters = None
                    else:
                        counters = (game.version, game.activity_version)
                        due = time.monotonic() - heartbeat >= 15
                        state = (
                            await public_state(session, game) if counters != sent or due else None
                        )
                        if game.status != GameStatus.ACTIVE and game.ended_at is not None:
                            ended = await database_now(session) - game.ended_at
                            closes_in = ENDED_GRACE_SECONDS - ended.total_seconds()
            if counters is None:
                await ws.close(code=4403)
                return
            if state is not None:
                await send(state)
                sent = counters
            if due:
                await send({"type": "heartbeat"})
                heartbeat = time.monotonic()
            if closes_in is not None and closes_in <= 0:
                await ws.close(code=1000)
                return
            timeout = 5.0 if closes_in is None else min(5.0, closes_in)
            wake_task = asyncio.create_task(changed.wait())
            done, _ = await asyncio.wait(
                {receive_task, wake_task}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
            )
            await _cancel_tasks(wake_task)
            wake_task = None
            if receive_task in done:
                message = receive_task.result()
                if message["type"] == "websocket.disconnect":
                    raise WebSocketDisconnect(message.get("code", 1000))
                raise ValueError("Spectators cannot send messages")
    except WebSocketDisconnect:
        pass
    except AuthError:
        if accepted:
            await ws.close(code=4401)
    except HTTPException as exc:
        # 1008 tells the page the link is no longer valid; a rate limit is only "try later".
        await ws.close(code=1013 if exc.status_code == 429 else 1008)
    except TimeoutError:
        await ws.close(code=1013)
    except ValueError:
        await ws.close(code=1008)
    except SQLAlchemyError:
        logger.warning("Watch database operation unavailable")
        await ws.close(code=1013)
    finally:
        if changed is not None:
            notifications.unsubscribe(game_id, changed)
        if key is not None:
            slots[key] -= 1
            if slots[key] == 0:
                del slots[key]
        if counted:
            ws.app.state.spectator_connections -= 1
        await _cancel_tasks(*(task for task in (receive_task, wake_task) if task is not None))
