"""Verify a second live game can advance while a Hard opening is pending."""

import json
from contextlib import ExitStack
from time import perf_counter
from typing import Any
from uuid import uuid4

from websockets.sync.client import connect
from wire_smoke import ORIGIN, account, api, send_move, state, ws_url


def main() -> None:
    suffix = uuid4().hex[:10]
    human = account("ai_" + suffix)
    opponent = account("peer_" + suffix)
    room = api("/games", human, {"opponent": "peer_" + suffix})["id"]
    ai = api("/games/computer", human, {"level": 3, "color": "b"})["id"]
    with ExitStack() as stack:

        def join(game: str, token: str) -> Any:
            ws = stack.enter_context(connect(ws_url(game), origin=ORIGIN, proxy=None))
            ws.send(json.dumps({"type": "auth", "token": token}))
            assert state(ws)["version"] == 0
            return ws

        white, black = join(room, human), join(room, opponent)
        computer = join(ai, human)
        started = perf_counter()
        send_move(white, 0, "e2e4")
        assert state(black)["version"] == 1
        elapsed = perf_counter() - started
        reply = state(computer)
        assert reply["version"] == 1 and reply["position"]["turn"] == "b"
        assert not reply["rated"] and not reply["clock"]["timed"]
        print(f"Live move {elapsed * 1000:.1f}ms, Hard reply {(perf_counter() - started):.2f}s")
        assert elapsed < 0.5, "Live game stalled during search"


if __name__ == "__main__":
    main()
