"""Edge cases of the player socket: handshakes, bad frames, request ids and late flags."""

import json
from contextlib import ExitStack
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api import games as games_api
from tests.integration.helpers import (
    both,
    closed_with,
    connect,
    error,
    execute,
    expire_turn,
    fast_clock,
    frame,
    game_row,
    move,
    moves,
    pair,
    room,
    send_raw,
)


def refused(client: TestClient, game_id: str, first_frame: str | bytes) -> int:
    """Send one raw first frame and return the close code.

    Unlike closed_with, the very next receive must be the close: an accepted handshake fails.
    """
    with client.websocket_connect(f"/api/v1/games/{game_id}/ws") as ws:
        send_raw(ws, first_frame)
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    return closed.value.code


def test_malformed_auth_frames_close_as_policy_violations(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    for first_frame in (
        "not json",
        "[]",
        json.dumps({"type": "auth"}),
        json.dumps({"type": "hello", "token": white}),
        json.dumps({"type": "auth", "token": white, "extra": "x"}),
        json.dumps({"type": "auth", "token": 1}),
        # Oversized before parsing, even with a valid token inside.
        json.dumps({"type": "auth", "token": white, "pad": "x" * 5000}),
        json.dumps({"type": "auth", "token": white + " " * 5000}),
        json.dumps({"type": "auth", "token": white}).encode(),
    ):
        assert refused(auth_client, game_id, first_frame) == 1008, first_frame
    # None of the refused handshakes left a slot or a subscription behind.
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.game_notifications.subscribers == {}
    with connect(auth_client, game_id, white) as ws:
        assert frame(ws)["color"] == "w"


def test_slow_auth_frame_closes_as_try_again(auth_client: TestClient) -> None:
    """A late auth frame is a slow link, not a bad one: 1013 keeps the page reconnecting."""
    game_id, _, _ = room(auth_client)
    # No auth frame within 5 s.
    with auth_client.websocket_connect(f"/api/v1/games/{game_id}/ws") as ws:
        closed_with(ws, 1013)
    assert auth_client.app.state.game_connections == {}


def test_full_server_refuses_before_accepting(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    slots = auth_client.app.state.game_connections
    slots["filler"] = 128
    try:
        with pytest.raises(WebSocketDisconnect) as closed:
            with connect(auth_client, game_id, white) as ws:
                ws.receive_json()
        assert closed.value.code == 1013
    finally:
        del slots["filler"]
    assert slots == {}


def test_unauthenticated_sockets_are_capped_per_address(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    slots = auth_client.app.state.game_connections
    with ExitStack() as stack:
        for _ in range(8):
            stack.enter_context(auth_client.websocket_connect(f"/api/v1/games/{game_id}/ws"))
        for path in ("ws", "watch"):
            with pytest.raises(WebSocketDisconnect) as closed:
                with auth_client.websocket_connect(f"/api/v1/games/{game_id}/{path}") as ws:
                    ws.receive_json()
            assert closed.value.code == 1013, path
        other = TestClient(
            auth_client.app,
            client=("198.51.100.20", 50000),
            headers={"Origin": auth_client.headers["origin"]},
        )
        other.portal = auth_client.portal  # same event loop as the app (see test_auth)
        with connect(other, game_id, white) as ws:
            assert frame(ws)["color"] == "w"
    assert slots == {}


def test_flooding_the_socket_gets_a_refusal_then_a_close(auth_client: TestClient) -> None:
    """120 frames a minute is far above any real player, so going over closes the socket
    instead of letting each extra frame keep costing a database write."""
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        frame(ws)
        for _ in range(120):
            ws.send_json({"type": "nope"})
            error(ws, "invalid")
        ws.send_json({"type": "nope"})
        reply = ws.receive_json()
        assert (reply["type"], reply["code"]) == ("error", "rate_limited")
        closed_with(ws, 1008)


def test_illegal_move_is_invalid_and_keeps_the_socket(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        illegal = move(0, "e2e5")
        w.send_json(illegal)
        message = frame(w, "error")
        assert message == {
            "type": "error",
            "code": "invalid",
            "message": "Invalid or illegal move",
            "action": "move",
            "request_id": illegal["request_id"],
        }
        assert frame(w)["version"] == 0
        # Moving the opponent's piece is illegal too, not "not your turn".
        w.send_json(move(0, "e7e5"))
        assert error(w, "invalid")["version"] == 0
        w.send_json(move(0, "e2e4"))
        assert [state["version"] for state in both(w, b)] == [1, 1]
    assert game_row(game[0], "version, ply_count") == (1, 1)


def test_request_id_is_bound_to_its_mover_and_move(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        _, _, first = moves(w, b, ["e2e4"])
        # The same id for a different move, even a legal one, is a conflict...
        w.send_json(move(1, "d2d4") | {"request_id": first["request_id"]})
        assert error(w, "conflict")["version"] == 1
        # ...and so is the opponent replaying the mover's id with the same move.
        b.send_json(first)
        error(b, "conflict")
        # A true retry is acknowledged with the current state and changes nothing.
        w.send_json(first)
        assert frame(w)["version"] == 1
        b.send_json(move(1, "e7e5"))
        assert [state["version"] for state in both(w, b)] == [2, 2]
    assert execute("SELECT count(*) FROM moves WHERE game_id=:id", id=game[0]) == [(2,)]


def test_stale_version_is_a_conflict_with_a_resync(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        # A version from the future and one from the past both resynchronise.
        for version in (0, 7):
            w.send_json(move(version, "g1f3"))
            assert error(w, "conflict")["version"] == 2
        w.send_json(move(2, "g1f3"))
        assert [state["version"] for state in both(w, b)] == [3, 3]


def test_moves_after_the_game_ended_are_refused_as_ended(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["f2f3", "e7e5", "g2g4", "d8h4"])
        assert game_row(game[0], "result, termination") == ("0-1", "checkmate")
        w.send_json(move(4, "a2a3"))
        assert error(w, "ended")["status"] == "finished"
        b.send_json({"type": "draw", "action": "offer"})
        error(b, "ended")
        b.send_json({"type": "resign"})
        error(b, "ended")


@pytest.mark.parametrize(
    "sender, message",
    [("black", {"type": "resign"}), ("white", {"type": "draw", "action": "offer"})],
)
def test_a_fallen_flag_beats_a_late_resignation_or_offer(
    auth_client: TestClient, sender: str, message: dict[str, Any]
) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        expire_turn(game[0])
        # Black resigning (or White offering a draw) after White's flag fell: Black wins
        # on time, not by White's offer and not by Black's resignation.
        ws = w if sender == "white" else b
        ws.send_json(message)
        state = error(ws, "ended", skip_states=True)
        assert (state["result"], state["termination"]) == ("0-1", "timeout")
    assert game_row(game[0], "status, result, termination, draw_offer_from") == (
        "finished",
        "0-1",
        "timeout",
        None,
    )


def test_a_move_after_the_flag_gets_an_ended_reply(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        expire_turn(game[0])
        late = move(2, "g1f3")
        w.send_json(late)
        reply = w.receive_json()
        while reply["type"] == "state":
            reply = w.receive_json()
        assert reply["type"] == "error", reply
        assert (reply["code"], reply["action"], reply["request_id"]) == (
            "ended",
            "move",
            late["request_id"],
        )
        state = frame(w)
        assert (state["result"], state["termination"]) == ("0-1", "timeout")
    assert game_row(game[0], "ply_count") == (2,)


def test_repeating_your_own_draw_offer_changes_nothing(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        w.send_json({"type": "draw", "action": "offer"})
        offered, _ = both(w, b)
        assert offered["draw_offer"] == "w"
        before = game_row(game[0], "activity_version")
        w.send_json({"type": "draw", "action": "offer"})
        # Every handled frame resynchronises the sender; the repeat is a quiet no-op.
        state = frame(w)
        assert (state["draw_offer"], state["status"]) == ("w", "active")
        assert game_row(game[0], "activity_version, draw_offer_from") == (*before, "w")
        b.send_json({"type": "draw", "action": "decline"})
        declined, _ = both(w, b)
        assert declined["draw_offer"] is None


def test_rematch_edges(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "resign"})
        both(w, b)
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "accept"})
        started, _ = both(w, b)
        assert started["rematch"]["game_id"] is not None
        # After the rematch exists, a decline or cancel has nothing left to act on.
        for actor, action in ((b, "decline"), (w, "cancel")):
            actor.send_json({"type": "rematch", "action": action})
            assert error(actor, "conflict")["rematch"] == started["rematch"]
    assert execute("SELECT count(*) FROM games") == [(2,)]


def test_rematch_of_a_non_preset_time_control_is_refused(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "resign"})
        both(w, b)
        # Seeded legacy balance: no preset matches it, so there is nothing to replay.
        execute("UPDATE games SET increment_ms=1000 WHERE id=:id", id=game[0])
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "accept"})
        message = frame(b, "error")
        assert message["code"] == "conflict"
        assert message["message"] == "This time control cannot be replayed"
    assert execute("SELECT count(*) FROM games") == [(1,)]


def test_chat_and_unknown_frames_after_auth_are_answered_not_closed(
    auth_client: TestClient,
) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        for bad in ("null", "[]", '{"type": "move"}', "{", json.dumps({"type": "auth"})):
            w.send_text(bad)
            error(w, "invalid")
        w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "still here"})
        both(w, b)
        assert frame(w, "chat")["messages"][-1]["text"] == "still here"


def test_idle_sockets_get_a_heartbeat(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    game_id, white, _ = room(auth_client)
    fast_clock(monkeypatch, games_api)
    with connect(auth_client, game_id, white) as ws:
        assert frame(ws)["version"] == 0
        assert ws.receive_json() == {"type": "heartbeat"}
