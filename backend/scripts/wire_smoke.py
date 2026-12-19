"""Exercise a running local server over real HTTP and WebSocket connections.

Creates two test accounts and one unrated game. Use only a development database.
Run from backend: python scripts/wire_smoke.py

SMOKE_API_URL, SMOKE_PEER_URL and SMOKE_ORIGIN must be loopback addresses; set
SMOKE_ALLOW_REMOTE=1 only for a disposable server you own.

The other *_smoke.py scripts import their HTTP and WebSocket helpers from here.
"""

import json
import os
from http.cookiejar import CookieJar
from typing import Any
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

from websockets.sync.client import ClientConnection, connect

LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def require_loopback(name: str, url: str) -> str:
    """Return url, or exit when it is not a loopback address (same rule as playwright.config.ts)."""
    if urlsplit(url).hostname not in LOOPBACK and os.getenv("SMOKE_ALLOW_REMOTE") != "1":
        raise SystemExit(
            f"{name}={url} is not a loopback address. The smokes create accounts and games; "
            "set SMOKE_ALLOW_REMOTE=1 only for a disposable server you own."
        )
    return url


BASE = require_loopback("SMOKE_API_URL", os.getenv("SMOKE_API_URL", "http://127.0.0.1:8000"))
# A second API process for the cross-process checks (matchmaking, delivery).
PEER = require_loopback("SMOKE_PEER_URL", os.getenv("SMOKE_PEER_URL", BASE))
# An origin the server allows: SMOKE_ORIGIN, else the first CORS_ORIGINS entry (a JSON list).
ORIGIN = require_loopback(
    "SMOKE_ORIGIN",
    os.getenv("SMOKE_ORIGIN")
    or json.loads(os.getenv("CORS_ORIGINS") or '["http://localhost:5173"]')[0],
)


def account(name: str) -> str:
    opener = build_opener(HTTPCookieProcessor(CookieJar()))
    with opener.open(BASE + "/api/v1/auth/csrf", timeout=10) as response:
        csrf = json.load(response)["csrf_token"]
    data = json.dumps(
        {"username": name, "email": f"{name}@example.com", "password": "Smoke-password-12345"}
    ).encode()
    request = Request(
        BASE + "/api/v1/auth/register",
        data=data,
        headers={
            "Origin": ORIGIN,
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
        },
    )
    with opener.open(request, timeout=10) as response:
        return str(json.load(response)["access_token"])


def api(
    path: str,
    token: str,
    data: dict[str, Any] | None = None,
    *,
    base: str = BASE,
    method: str | None = None,
) -> Any:
    """Call /api/v1{path} with a bearer token; POST when data is given, else GET."""
    request = Request(
        f"{base}/api/v1{path}",
        data=json.dumps(data).encode() if data is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method=method,
    )
    with build_opener().open(request, timeout=15) as response:
        return json.load(response)


def ws_url(game_id: str, base: str = BASE) -> str:
    return base.replace("http", "ws", 1) + f"/api/v1/games/{game_id}/ws"


def send_move(ws: ClientConnection, version: int, uci: str) -> dict[str, Any]:
    """Send a versioned move with a fresh request id and return the frame sent."""
    frame = {"type": "move", "version": version, "request_id": str(uuid4()), "uci": uci}
    ws.send(json.dumps(frame))
    return frame


def state(ws: ClientConnection, min_version: int | None = None) -> dict[str, Any]:
    """Return the next state frame, skipping heartbeats.

    Without min_version any other frame fails the check. With it, error frames fail
    and other frames and states below that version are skipped.
    """
    while True:
        message = json.loads(ws.recv(timeout=10))
        if message["type"] == "heartbeat":
            continue
        if min_version is None:
            assert message["type"] == "state", message
        else:
            assert message["type"] != "error", message
            if message["type"] != "state" or message["version"] < min_version:
                continue
        return dict(message)


def main() -> None:
    suffix = uuid4().hex[:12]
    white, black = account("w_" + suffix), account("b_" + suffix)
    game_id = api("/games", white, {"opponent": "b_" + suffix})["id"]
    url = ws_url(game_id)
    with connect(url, origin=ORIGIN, proxy=None) as w, connect(url, origin=ORIGIN, proxy=None) as b:
        w.send(json.dumps({"type": "auth", "token": white}))
        b.send(json.dumps({"type": "auth", "token": black}))
        assert state(w)["version"] == state(b)["version"] == 0
        for version, uci in enumerate(["f2f3", "e7e5", "g2g4", "d8h4"]):
            send_move(w if version % 2 == 0 else b, version, uci)
            latest = state(w)
            assert latest["version"] == state(b)["version"] == version + 1
        assert latest["result"] == "0-1"
        assert latest["moves"][-1]["san"] == "Qh4#"
    with connect(url, origin=ORIGIN, proxy=None) as ws:
        ws.send(json.dumps({"type": "auth", "token": white}))
        assert state(ws)["version"] == 4
    print("Wire checks passed: HTTP auth, two WebSockets, synchronized moves, SAN mate, reconnect.")


if __name__ == "__main__":
    main()
