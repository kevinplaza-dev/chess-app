"""Verify a second live game can advance while a Hard opening is pending."""

import json
from contextlib import ExitStack
from time import perf_counter
from typing import Any
from uuid import uuid4

from history_smoke import request, state
from websockets.sync.client import connect
from wire_smoke import BASE, ORIGIN, account


def main() -> None:
    suffix = uuid4().hex[:10]
    human = account("ai_" + suffix)
    opponent = account("peer_" + suffix)
    room = request("/games", human, {"opponent": "peer_" + suffix})["id"]
    ai = request("/games/computer", human, {"level": 3, "color": "b"})["id"]
    with ExitStack() as stack:

        def join(game: str, token: str) -> Any:
            url = BASE.replace("http", "ws", 1) + f"/api/v1/games/{game}/ws"
            ws = stack.enter_context(connect(url, origin=ORIGIN, proxy=None))
            ws.send(json.dumps({"type": "auth", "token": token}))
            assert state(ws)["version"] == 0
            return ws

        white, black = join(room, human), join(room, opponent)
        computer = join(ai, human)
        started = perf_counter()
        white.send(
            json.dumps(
                {
                    "type": "move",
                    "version": 0,
                    "request_id": str(uuid4()),
                    "uci": "e2e4",
                }
            )
        )
        assert state(black)["version"] == 1
        elapsed = perf_counter() - started
        reply = state(computer)
        assert reply["version"] == 1 and reply["position"]["turn"] == "b"
        assert not reply["rated"] and not reply["clock"]["timed"]
        print(f"Live move {elapsed * 1000:.1f}ms, Hard reply {(perf_counter() - started):.2f}s")
        assert elapsed < 0.5, "Live game stalled during search"


if __name__ == "__main__":
    main()
