"""Spectator fan-out: time from sending a move until the opponent, and the last of K
spectators, get the new state. Development database only.

Needs the perf_ players from scripts/seed_perf.py (spectators sign in as them, four
sockets each: the per-user cap). Creates two disposable accounts and one unrated game.
Run from backend (or the api container): SPECTATORS=16 python scripts/fanout_smoke.py
docs/perf/DATABASE_WEBSOCKET.md lists the results and the exact commands.
"""

import json
import os
import random
import statistics
import threading
import time
from contextlib import ExitStack
from http.cookiejar import CookieJar
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

from websockets.sync.client import ClientConnection, connect
from websockets.typing import Origin
from wire_smoke import BASE, ORIGIN, account, api, send_move, state, ws_url

PASSWORD = "Perf-password-12345"  # seed_perf.PASSWORD
MOVES = 20


def login(name: str) -> str:
    opener = build_opener(HTTPCookieProcessor(CookieJar()))
    with opener.open(BASE + "/api/v1/auth/csrf", timeout=10) as response:
        csrf = json.load(response)["csrf_token"]
    request = Request(
        BASE + "/api/v1/auth/login",
        data=json.dumps({"email": f"{name}@example.com", "password": PASSWORD}).encode(),
        headers={"Origin": ORIGIN, "Content-Type": "application/json", "X-CSRF-Token": csrf},
    )
    with opener.open(request, timeout=10) as response:
        return str(json.load(response)["access_token"])


def record(ws: ClientConnection, arrivals: dict[int, float]) -> None:
    """Note when each state version first reaches this spectator."""
    try:
        while True:
            message = json.loads(ws.recv(timeout=30))
            if message["type"] == "state":
                arrivals.setdefault(message["version"], time.perf_counter())
    except Exception:
        pass  # closed or idle: the main thread reports what arrived


def main() -> None:
    spectators = int(os.getenv("SPECTATORS", "0"))
    suffix = uuid4().hex[:10]
    white, black = account("w_" + suffix), account("b_" + suffix)
    game_id = api("/games", white, {"opponent": "b_" + suffix})["id"]
    key = api(f"/games/{game_id}/watch-link", white, {})["key"]
    viewers = [login(f"perf_{i:04d}") for i in range((spectators + 3) // 4)]
    arrivals: list[dict[int, float]] = [{} for _ in range(spectators)]
    watch_url = BASE.replace("http", "ws", 1) + f"/api/v1/games/{game_id}/watch"
    origin = Origin(ORIGIN)
    sockets = ExitStack()  # left open: os._exit below skips closing K sockets one by one
    for i in range(spectators):
        ws = sockets.enter_context(connect(watch_url, origin=origin, proxy=None))
        ws.send(json.dumps({"type": "auth", "token": viewers[i // 4], "watch_key": key}))
        threading.Thread(target=record, args=(ws, arrivals[i]), daemon=True).start()
    opponent_ms: list[float] = []
    last_ms: list[float] = []
    rng = random.Random(17)
    url = ws_url(game_id)
    with connect(url, origin=origin, proxy=None) as w, connect(url, origin=origin, proxy=None) as b:
        w.send(json.dumps({"type": "auth", "token": white}))
        b.send(json.dumps({"type": "auth", "token": black}))
        latest = state(w, 0)
        state(b, 0)
        time.sleep(1)  # let every spectator receive its first state
        for version in range(MOVES):
            mover, other = (w, b) if version % 2 == 0 else (b, w)
            start = time.perf_counter()
            send_move(mover, version, rng.choice(latest["position"]["legal_moves"]))
            latest = state(other, version + 1)
            opponent_ms.append((time.perf_counter() - start) * 1000)
            state(mover, version + 1)
            deadline = time.time() + 10
            while any(version + 1 not in a for a in arrivals) and time.time() < deadline:
                time.sleep(0.001)
            received = sum(version + 1 in a for a in arrivals)
            if received < spectators:
                raise SystemExit(
                    f"Only {received} of {spectators} spectators received state version "
                    f"{version + 1} within 10 s (a closed socket, e.g. 4403, also ends here)"
                )
            if spectators:
                last_ms.append((max(a[version + 1] for a in arrivals) - start) * 1000)
            time.sleep(0.05)
    line = (
        f"spectators={spectators} opponent mean={statistics.mean(opponent_ms):.1f} "
        f"max={max(opponent_ms):.1f} ms"
    )
    if last_ms:
        line += (
            f" | last spectator mean={statistics.mean(last_ms):.1f} "
            f"p50={statistics.median(last_ms):.1f} max={max(last_ms):.1f} ms"
        )
    print(line, flush=True)
    os._exit(0)


if __name__ == "__main__":
    main()
