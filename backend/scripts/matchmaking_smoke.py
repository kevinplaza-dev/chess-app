"""Create two local accounts, pair them, and settle a rated game over real sockets."""

import json
import os
from uuid import uuid4

from websockets.sync.client import connect
from wire_smoke import BASE, ORIGIN, account, api, send_move, state, ws_url

PEER = os.getenv("SMOKE_PEER_URL", BASE)


def main() -> None:
    suffix = uuid4().hex[:12]
    a_token, b_token = account("a_" + suffix), account("b_" + suffix)
    path = "/matchmaking"
    control = {"time_control": "3+2"}
    waiting = api(path, a_token, control)
    assert waiting["state"] == "queued"
    assert api(f"{path}/{waiting['ticket_id']}", a_token, method="DELETE") == {"state": "idle"}
    assert api(path, a_token, base=PEER) == {"state": "idle"}
    waiting = api(path, a_token, control)
    match = api(path, b_token, control, base=PEER)
    assert match["state"] == "matched"
    assert api(f"{path}/{waiting['ticket_id']}", a_token, method="PUT") == match

    with (
        connect(ws_url(match["game_id"]), origin=ORIGIN, proxy=None) as a,
        connect(ws_url(match["game_id"], PEER), origin=ORIGIN, proxy=None) as b,
    ):
        a.send(json.dumps({"type": "auth", "token": a_token}))
        b.send(json.dumps({"type": "auth", "token": b_token}))
        first, second = state(a), state(b)
        assert first["rated"] and second["rated"]
        assert first["color"] != second["color"]
        assert (first["player_rating"], first["opponent_rating"]) == (1200, 1200)
        assert (second["player_rating"], second["opponent_rating"]) == (1200, 1200)
        white, black = (a, b) if first["color"] == "w" else (b, a)
        for version, uci in enumerate(["f2f3", "e7e5", "g2g4", "d8h4"]):
            message = send_move(white if version % 2 == 0 else black, version, uci)
            w_state, b_state = state(white), state(black)
            assert w_state["version"] == b_state["version"] == version + 1
        assert w_state["result"] == b_state["result"] == "0-1"
        assert w_state["rating_change"] == {"before": 1200, "after": 1184}
        assert b_state["rating_change"] == {"before": 1200, "after": 1216}
        assert (w_state["player_rating"], w_state["opponent_rating"]) == (1184, 1216)
        assert (b_state["player_rating"], b_state["opponent_rating"]) == (1216, 1184)
        black.send(json.dumps(message))
        assert state(black)["rating_change"] == b_state["rating_change"]
    assert api(path, a_token) == api(path, b_token, base=PEER) == {"state": "idle"}
    ratings = [
        next(
            row["rating"]
            for row in api("/auth/me", token, base=base)["ratings"]
            if row["speed"] == "blitz"
        )
        for base, token in ((BASE, a_token), (PEER, b_token))
    ]
    assert sorted(ratings) == [1184, 1216]
    print("Rated wire checks passed: cancel, pairing, synchronized mate, ratings, duplicate move.")


if __name__ == "__main__":
    main()
