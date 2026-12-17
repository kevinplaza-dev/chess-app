"""Real HTTP/WebSocket history round trip. Creates disposable development accounts.

Run from backend with the local app running: python scripts/history_smoke.py
"""

import json
from urllib.error import HTTPError
from uuid import uuid4

from websockets.sync.client import connect
from wire_smoke import ORIGIN, account, api, send_move, state, ws_url


def main() -> None:
    suffix = uuid4().hex[:10]
    first, second = account("hw_" + suffix), account("hb_" + suffix)
    game_id = api("/games", first, {"opponent": "hb_" + suffix})["id"]
    url = ws_url(game_id)
    with (
        connect(url, origin=ORIGIN, proxy=None) as white,
        connect(url, origin=ORIGIN, proxy=None) as black,
    ):
        white.send(json.dumps({"type": "auth", "token": first}))
        black.send(json.dumps({"type": "auth", "token": second}))
        state(white)
        state(black)
        for version, uci in enumerate(("f2f3", "e7e5", "g2g4", "d8h4")):
            send_move(white if version % 2 == 0 else black, version, uci)
            latest = state(white)
            assert latest["version"] == state(black)["version"] == version + 1
    detail = api(f"/history/online/{game_id}", first)
    assert detail["moves"][-1]["fen_after"] == latest["position"]["fen"]
    assert detail["pgn"].endswith("1. f3 e5 2. g4 Qh4# 0-1\n")
    for token in (first, second):
        listing = api("/history", token)
        assert listing["items"][0]["id"] == game_id
    imported = api("/history/import", first, {"pgn": detail["pgn"]})
    assert imported["moves"] == detail["moves"]
    assert imported["result"] == detail["result"]
    assert api(f"/history/import/{imported['id']}", first) == imported
    try:
        api(f"/history/import/{imported['id']}", second)
        raise AssertionError("Another account accessed a private import")
    except HTTPError as exc:
        assert exc.code == 404
    print("History wire checks passed: two players, checkmate, history, PGN round trip, privacy.")


if __name__ == "__main__":
    main()
