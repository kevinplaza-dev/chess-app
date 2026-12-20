"""Handshake and slot bookkeeping shared by the player and spectator sockets.
Each socket keeps its own close codes, which differ on purpose."""

import asyncio
import json
from typing import Any

from anyio import CancelScope
from fastapi import WebSocket, WebSocketDisconnect

# Both kinds of socket share one budget in app.state.game_connections, keyed by user
# id ("pending:<client address>" until the first frame authenticates).
TOTAL_SOCKETS = 128
USER_SOCKETS = 4
PENDING_SOCKETS = 8


async def cancel_tasks(*tasks: asyncio.Task[Any]) -> None:
    # TestClient (and other AnyIO callers) can cancel us while gather is draining
    # a mixture of pending and already-cancelled children. Shield that drain so
    # gather cannot replace the caller's cancellation with a child's bare one.
    # Cancellation of the handler itself still propagates outside this scope.
    with CancelScope(shield=True):
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def claim_slot(slots: dict[str, int], key: str) -> None:
    slots[key] = slots.get(key, 0) + 1


def release_slot(slots: dict[str, int], key: str) -> None:
    """Synchronous, so a handler cancelled during teardown still releases it."""
    slots[key] -= 1
    if slots[key] == 0:
        del slots[key]


async def send_json(ws: WebSocket, data: dict[str, Any]) -> None:
    async with asyncio.timeout(5):
        await ws.send_json(data)


async def receive_text(ws: WebSocket) -> str:
    message = await ws.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1000))
    value = message.get("text")
    if not isinstance(value, str):
        raise ValueError("Text messages required")
    return value


async def read_auth_frame(ws: WebSocket, fields: set[str]) -> dict[str, str]:
    """The first frame: {"type": "auth"} plus exactly these string fields, within 5 s.
    Raises TimeoutError, WebSocketDisconnect or ValueError."""
    async with asyncio.timeout(5):
        raw = await receive_text(ws)
    if len(raw) > 5000:
        raise ValueError("Oversized authentication frame")
    auth = json.loads(raw)
    if (
        not isinstance(auth, dict)
        or set(auth) != {"type", *fields}
        or auth["type"] != "auth"
        or not all(isinstance(auth[field], str) for field in fields)
    ):
        raise ValueError("Invalid authentication frame")
    return auth
