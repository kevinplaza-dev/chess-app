"""Resignation, draw offers, chat and rematches over the player socket."""

import asyncio
import json
import time
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.api import games
from app.db.models import Game
from app.services import clocks
from app.services.chat import post_message
from app.services.clocks import database_now, sweep_once
from app.services.games import locked_game, rematch
from tests.integration.helpers import (
    HISTORY,
    bearer,
    both,
    connect,
    create,
    error,
    execute,
    expire_turn,
    frame,
    game_row,
    move,
    moves,
    pair,
    player,
    ranked_room,
    rating_rows,
    register,
    room,
    sockets,
    user_id,
)


def finished_room(client: TestClient) -> tuple[str, str, str]:
    game = room(client)
    with pair(client, game) as (w, b):
        w.send_json({"type": "resign"})
        a, _ = both(w, b)
        assert a["termination"] == "aborted"
        assert a["rematch"] == {"offer_from": None, "game_id": None}
    return game


def test_state_has_social_fields(auth_client: TestClient) -> None:
    with pair(auth_client, room(auth_client)) as (w, _):
        w.send_json({"type": "draw", "action": "decline"})
        state = error(w, "conflict")
        # Each player coming online bumped it once.
        assert state["activity_version"] == 2
        assert state["termination"] is None and state["draw_offer"] is None
        assert state["presence"] == {"white": True, "black": True}
        assert state["forfeit"] is None and state["rematch"] is None
        assert state["watchable"] is False


@pytest.mark.parametrize("resigner", ["w", "b"])
def test_rated_resignation_settles_once(auth_client: TestClient, resigner: str) -> None:
    room_ = ranked_room(auth_client)
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4", "e7e5"])
        actor = white if resigner == "w" else black
        actor.send_json({"type": "resign"})
        a, b = both(white, black)
        expected = "0-1" if resigner == "w" else "1-0"
        for state in (a, b):
            assert state["result"] == expected and state["termination"] == "resignation"
            assert state["status"] == "finished" and state["version"] == 3
            assert state["rating_change"] is not None
        actor.send_json({"type": "resign"})
        assert error(actor, "ended")["result"] == expected
    assert rating_rows() == [(1184, 0, 1, 0), (1216, 1, 0, 0)]
    assert execute("SELECT count(*) FROM rating_changes") == [(2,)]


@pytest.mark.parametrize("plies", [0, 1])
def test_resign_in_first_move_phase_aborts_unrated(auth_client: TestClient, plies: int) -> None:
    room_ = ranked_room(auth_client)
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4", "e7e5"][:plies])
        white.send_json({"type": "resign"})
        a, _ = both(white, black)
        assert (a["status"], a["result"], a["termination"], a["rated"]) == (
            "aborted",
            "*",
            "aborted",
            False,
        )
    assert execute("SELECT count(*) FROM rating_changes") == [(0,)]
    assert rating_rows() == [(1200, 0, 0, 0)] * 2


def test_computer_game_can_resign(auth_client: TestClient) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token, 1, color="w")
    with connect(auth_client, game_id, token) as ws:
        assert frame(ws)["version"] == 0
        ws.send_json({"type": "resign"})
        state = frame(ws)
        assert (state["result"], state["termination"]) == ("0-1", "resignation")
        assert state["rematch"] is None
        for message in (
            {"type": "draw", "action": "offer"},
            {"type": "chat", "request_id": str(uuid4()), "text": "hi"},
            {"type": "rematch", "action": "offer"},
        ):
            ws.send_json(message)
            error(ws, "forbidden")


def test_draw_needs_two_plies_and_bad_frames_are_invalid(auth_client: TestClient) -> None:
    with pair(auth_client, room(auth_client)) as (w, b):
        w.send_json({"type": "draw", "action": "offer"})
        error(w, "conflict")
        w.send_json(move(0, "e2e4"))
        both(w, b)
        b.send_json({"type": "draw", "action": "offer"})
        error(b, "conflict")
        for bad in (
            {"type": "draw", "action": "maybe"},
            {"type": "resign", "extra": 1},
            {"type": "shout"},
            {"type": "chat", "request_id": "nope", "text": "x"},
        ):
            b.send_json(bad)
            error(b, "invalid")


def test_rated_draw_by_agreement(auth_client: TestClient) -> None:
    room_ = ranked_room(auth_client)
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4", "e7e5"])
        white.send_json({"type": "draw", "action": "offer"})
        a, b = both(white, black)
        assert a["draw_offer"] == b["draw_offer"] == "w"
        assert (a["version"], a["activity_version"]) == (2, 3)
        white.send_json({"type": "draw", "action": "accept"})
        assert error(white, "conflict")["status"] == "active"
        black.send_json({"type": "draw", "action": "accept"})
        a, b = both(white, black)
        for state in (a, b):
            assert (state["result"], state["termination"]) == ("1/2-1/2", "agreement")
            assert state["draw_offer"] is None
            assert state["rating_change"] == {"before": 1200, "after": 1200}
    assert rating_rows() == [(1200, 0, 0, 1)] * 2


def test_moves_clear_only_the_opponents_offer(auth_client: TestClient) -> None:
    with pair(auth_client, room(auth_client)) as (w, b):
        w.send_json(move(0, "e2e4"))
        both(w, b)
        b.send_json(move(1, "e7e5"))
        both(w, b)
        w.send_json({"type": "draw", "action": "offer"})
        both(w, b)
        # The version did not change, so a move prepared before the offer still applies.
        w.send_json(move(2, "g1f3"))
        a, _ = both(w, b)
        assert a["draw_offer"] == "w" and a["version"] == 3
        b.send_json(move(3, "b8c6"))
        a, _ = both(w, b)
        assert a["draw_offer"] is None and a["activity_version"] == 4
        b.send_json({"type": "draw", "action": "accept"})
        error(b, "conflict")
        w.send_json({"type": "draw", "action": "offer"})
        both(w, b)
        b.send_json({"type": "draw", "action": "decline"})
        a, _ = both(w, b)
        assert a["draw_offer"] is None and a["status"] == "active"
        w.send_json({"type": "draw", "action": "offer"})
        both(w, b)
        b.send_json({"type": "draw", "action": "offer"})
        a, _ = both(w, b)
        assert (a["result"], a["termination"]) == ("1/2-1/2", "agreement")


def test_flag_beats_draw_accept_and_sweep_clears_offer(auth_client: TestClient) -> None:
    for accept in (True, False):
        auth_client.cookies.clear()
        execute("TRUNCATE TABLE users CASCADE")
        game = room(auth_client)
        with pair(auth_client, game) as (w, b):
            w.send_json(move(0, "e2e4"))
            both(w, b)
            b.send_json(move(1, "e7e5"))
            both(w, b)
            w.send_json({"type": "draw", "action": "offer"})
            both(w, b)
            expire_turn(game[0])
            if accept:
                b.send_json({"type": "draw", "action": "accept"})
                # The clock worker may finish the game first; either way the flag wins.
                state = error(b, "ended", skip_states=True)
            else:
                assert auth_client.portal is not None
                auth_client.portal.call(sweep_once, auth_client.app.state.database)
                state = frame(b)
            assert (state["termination"], state["draw_offer"]) == ("timeout", None)
        assert game_row(game[0], "status, result, draw_offer_from") == ("finished", "0-1", None)


def test_chat_is_masked_idempotent_and_replayed(auth_client: TestClient) -> None:
    game = room(auth_client)
    request_id = str(uuid4())
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "chat", "request_id": request_id, "text": " good game, shit "})
        for ws in (w, b):
            state = frame(ws)
            assert (state["version"], state["activity_version"]) == (0, 3)
            [message] = frame(ws, "chat")["messages"]
            assert message["color"] == "w" and message["text"] == "good game, ****"
            assert isinstance(message["id"], int) and message["sent_at"]
            assert message["request_id"] == request_id
        w.send_json({"type": "chat", "request_id": request_id, "text": "good game, shit"})
        assert frame(w)["activity_version"] == 3
        w.send_json({"type": "chat", "request_id": request_id, "text": "different"})
        error(w, "conflict")
        b.send_json({"type": "chat", "request_id": request_id, "text": "good game, shit"})
        error(b, "conflict")
        b.send_json({"type": "chat", "request_id": str(uuid4()), "text": "<img onerror=x>"})
        both(w, b)
        assert frame(w, "chat")["messages"][0]["text"] == "<img onerror=x>"
        assert frame(b, "chat")["messages"][0]["color"] == "b"
        b.send_json({"type": "chat", "request_id": str(uuid4()), "text": "\u200b"})
        error(b, "invalid")
        # A move with the version from before the chat still applies.
        w.send_json(move(0, "e2e4"))
        assert both(w, b)[0]["version"] == 1
    assert execute("SELECT body FROM game_messages ORDER BY id") == [
        ("good game, ****",),
        ("<img onerror=x>",),
    ]
    with connect(auth_client, game[0], game[2]) as again:
        frame(again)
        replay = frame(again, "chat")["messages"]
        assert [m["text"] for m in replay] == ["good game, ****", "<img onerror=x>"]
        assert replay[0]["id"] < replay[1]["id"]
        assert replay[0]["request_id"] == request_id
        assert str(UUID(replay[1]["request_id"])) == replay[1]["request_id"] != request_id


def test_chat_limits_keep_the_socket_open(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        for _ in range(5):
            w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "hello"})
            frame(w)
            frame(w, "chat")
        w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "hello"})
        error(w, "rate_limited")
        w.send_json(move(0, "e2e4"))
        assert frame(w)["version"] == 1
    execute("TRUNCATE TABLE auth_throttles")
    execute(
        "INSERT INTO game_messages (game_id, user_id, request_id, body) "
        "SELECT :id, (SELECT id FROM users WHERE username='whiteplayer'), gen_random_uuid(), 'x' "
        "FROM generate_series(1, 55)",
        id=game_id,
    )
    with connect(auth_client, game_id, white) as w:
        frame(w)
        assert len(frame(w, "chat")["messages"]) == 50
        w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "hello"})
        error(w, "rate_limited")
        w.send_json({"type": "resign"})
        assert frame(w)["status"] == "aborted"


def test_chat_window_and_strangers(auth_client: TestClient) -> None:
    game_id, white, _ = finished_room(auth_client)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "gg"})
        frame(w)
        frame(w, "chat")
        execute(
            "UPDATE games SET created_at=created_at-interval '1 hour', "
            "ended_at=clock_timestamp()-interval '11 minutes' WHERE id=:id",
            id=game_id,
        )
        w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "late"})
        error(w, "conflict")
    auth_client.cookies.clear()
    stranger = register(auth_client, "stranger")
    with connect(auth_client, game_id, stranger) as ws:
        assert frame(ws, "error")["code"] == "not_found"
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008
    ticket = auth_client.get(f"/api/v1/games/{game_id}/ticket", headers=bearer(stranger))
    assert ticket.status_code == 404


def test_chat_arrives_through_notify(auth_client: TestClient) -> None:
    game_id, _, black = room(auth_client)
    white_id = user_id("whiteplayer")
    assert auth_client.portal is not None

    async def post() -> None:
        async with auth_client.app.state.database.sessions() as session, session.begin():
            game = await session.get(Game, UUID(game_id), with_for_update=True)
            assert game is not None
            await post_message(
                session, game, white_id, uuid4(), "from elsewhere", await database_now(session)
            )

    with connect(auth_client, game_id, black) as b:
        frame(b)
        started = time.monotonic()
        auth_client.portal.call(post)
        assert frame(b)["activity_version"] == 2
        assert frame(b, "chat")["messages"][0]["text"] == "from elsewhere"
        # Under the 5 s fallback poll, so only the notification can explain it.
        assert time.monotonic() - started < 4


def test_rematch_offer_accept_swaps_colours(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        for action in ("offer", "accept", "decline", "cancel"):
            w.send_json({"type": "rematch", "action": action})
            error(w, "conflict")
        w.send_json({"type": "resign"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "offer"})
        a, _ = both(w, b)
        assert a["rematch"] == {"offer_from": "b", "game_id": None}
        b.send_json({"type": "rematch", "action": "accept"})
        error(b, "conflict")
        w.send_json({"type": "rematch", "action": "accept"})
        a, c = both(w, b)
        new_id = a["rematch"]["game_id"]
        assert new_id and c["rematch"]["game_id"] == new_id
        w.send_json({"type": "rematch", "action": "accept"})
        assert frame(w)["rematch"]["game_id"] == new_id
    assert game_row(new_id, "white_user_id, black_user_id, rated, status, initial_time_ms") == (
        user_id("blackplayer"),
        user_id("whiteplayer"),
        False,
        "active",
        600000,
    )
    assert execute("SELECT count(*) FROM games") == [(2,)]
    with connect(auth_client, new_id, game[2]) as ws:
        assert frame(ws)["color"] == "w"


@pytest.mark.parametrize("action", ["accept", "offer"])
def test_rematch_needs_the_offering_player_present(auth_client: TestClient, action: str) -> None:
    game_id, white, black = finished_room(auth_client)
    charges = create_game_charges(auth_client)
    with connect(auth_client, game_id, black) as b:
        frame(b)
        with connect(auth_client, game_id, white) as w:
            frame(w)
            w.send_json({"type": "rematch", "action": "offer"})
            while frame(w)["rematch"]["offer_from"] is None:
                pass
        while (state := frame(b))["presence"]["white"] or state["rematch"]["offer_from"] is None:
            pass
        b.send_json({"type": "rematch", "action": action})
        reply = frame(b, "error")
        assert (reply["code"], reply["message"]) == ("conflict", "Your opponent has left")
        # Nothing was created or charged, and the offer stands for when they return.
        assert frame(b)["rematch"] == {"offer_from": "w", "game_id": None}
    assert execute("SELECT count(*) FROM games") == [(1,)]
    assert create_game_charges(auth_client) == charges


def test_rematch_decline_cancel_and_crossing_offers(auth_client: TestClient) -> None:
    game = finished_room(auth_client)
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "cancel"})
        error(b, "conflict")
        w.send_json({"type": "rematch", "action": "cancel"})
        assert both(w, b)[0]["rematch"]["offer_from"] is None
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "decline"})
        assert both(w, b)[1]["rematch"] == {"offer_from": None, "game_id": None}
        b.send_json({"type": "rematch", "action": "decline"})
        error(b, "conflict")
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "offer"})
        assert both(w, b)[0]["rematch"]["game_id"] is not None
    assert execute("SELECT count(*) FROM games WHERE NOT rated") == [(2,)]


def test_concurrent_rematch_accepts_create_one_game(auth_client: TestClient) -> None:
    game = finished_room(auth_client)
    game_id = game[0]
    execute("UPDATE games SET rematch_offer_from='w' WHERE id=:id", id=game_id)
    black_id = user_id("blackplayer")
    database = auth_client.app.state.database

    async def accept() -> None:
        async with database.sessions() as session, session.begin():
            row = await locked_game(session, UUID(game_id), black_id, write=True)
            await rematch(session, row, black_id, "accept", await database_now(session))

    async def race() -> None:
        await asyncio.gather(accept(), accept())

    assert auth_client.portal is not None
    with pair(auth_client, game):  # The offering player must be present.
        auth_client.portal.call(race)
    assert execute("SELECT count(*) FROM games") == [(2,)]
    [(rematch_id,)] = execute("SELECT rematch_game_id FROM games WHERE id=:id", id=game_id)
    assert rematch_id is not None


@pytest.mark.parametrize(
    ("finish", "result", "termination", "pgn"),
    [
        ("resign", "0-1", "resignation", "normal"),
        ("agree", "1/2-1/2", "agreement", "normal"),
        ("abandon", "1-0", "abandoned", "abandoned"),
        ("abandon", "1/2-1/2", "abandoned", "abandoned"),
    ],
)
def test_pgn_exports_new_terminations(
    auth_client: TestClient, finish: str, result: str, termination: str, pgn: str
) -> None:
    room_ = ranked_room(auth_client)
    game_id, first, _ = room_
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4", "e7e5"])
        if finish == "resign":
            white.send_json({"type": "resign"})
            both(white, black)
        elif finish == "agree":
            white.send_json({"type": "draw", "action": "offer"})
            both(white, black)
            black.send_json({"type": "draw", "action": "accept"})
            both(white, black)
    if finish == "abandon":
        execute(
            "UPDATE games SET status='finished', result=:result, termination='abandoned', "
            "ended_at=clock_timestamp() WHERE id=:id",
            id=game_id,
            result=result,
        )
    item = auth_client.get(HISTORY, headers=bearer(first)).json()["items"][0]
    assert (item["status"], item["result"]) == ("finished", result)
    detail = auth_client.get(f"{HISTORY}/online/{game_id}", headers=bearer(first)).json()
    assert detail["termination"] == termination
    assert detail["headers"]["Termination"] == pgn
    assert f'[Termination "{pgn}"]' in detail["pgn"]
    assert detail["pgn"].rstrip().endswith(result)


def create_game_charges(client: TestClient) -> tuple[int, int]:
    """create-game attempts recorded for (whiteplayer, blackplayer)."""
    security = client.app.state.security  # type: ignore[attr-defined]
    counts = []
    for name in ("whiteplayer", "blackplayer"):
        key = security.throttle_key("create-game", str(user_id(name)))
        found = execute("SELECT attempts FROM auth_throttles WHERE key=:key", key=key)
        counts.append(found[0][0] if found else 0)
    return counts[0], counts[1]


def test_rematch_charges_create_game_only_when_it_creates(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        # The room itself cost White one create-game; refused accepts cost nothing.
        for _ in range(10):
            b.send_json({"type": "rematch", "action": "accept"})
            error(b, "conflict")
        assert create_game_charges(auth_client) == (1, 0)
        w.send_json({"type": "resign"})
        both(w, b)
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        w.send_json({"type": "rematch", "action": "accept"})
        error(w, "conflict")
        assert create_game_charges(auth_client) == (1, 0)
        b.send_json({"type": "rematch", "action": "accept"})
        new_id = both(w, b)[0]["rematch"]["game_id"]
        assert new_id and create_game_charges(auth_client) == (2, 1)
        # Once the rematch exists, repeated accepts and offers are free no-ops.
        for ws in (w, b) * 5:
            ws.send_json({"type": "rematch", "action": "accept"})
            assert frame(ws)["rematch"]["game_id"] == new_id
        b.send_json({"type": "rematch", "action": "offer"})
        assert frame(b)["rematch"]["game_id"] == new_id
    assert create_game_charges(auth_client) == (2, 1)
    assert execute("SELECT count(*) FROM games") == [(2,)]


def test_crossing_rematch_offer_charges_both_players(auth_client: TestClient) -> None:
    game = finished_room(auth_client)
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        assert create_game_charges(auth_client) == (1, 0)
        b.send_json({"type": "rematch", "action": "offer"})
        assert both(w, b)[0]["rematch"]["game_id"] is not None
    assert create_game_charges(auth_client) == (2, 1)
    # A player with no create-game budget left cannot be pulled into a new game.
    execute("UPDATE auth_throttles SET attempts=10")
    game_id = game[0]
    execute(
        "UPDATE games SET rematch_game_id=NULL, rematch_offer_from='w' WHERE id=:id", id=game_id
    )
    with pair(auth_client, game) as (w, b):
        b.send_json({"type": "rematch", "action": "offer"})
        error(b, "rate_limited")
    assert execute("SELECT count(*) FROM games") == [(2,)]


def test_frame_cap_counts_bytes(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        # 200 four-byte characters: about 890 bytes, within the cap.
        near = {"type": "chat", "request_id": str(uuid4()), "text": "😀" * 200}
        raw = json.dumps(near, ensure_ascii=False)
        assert 850 < len(raw.encode()) <= 1024
        w.send_text(raw)
        frame(w)
        assert frame(w, "chat")["messages"][0]["text"] == "😀" * 200
        over = {"type": "chat", "request_id": str(uuid4()), "text": "😀" * 240}
        raw = json.dumps(over, ensure_ascii=False)
        assert len(raw) < 1024 < len(raw.encode())
        w.send_text(raw)
        with pytest.raises(WebSocketDisconnect) as closed:
            w.receive_json()
        assert closed.value.code == 1008


def error_reply(ws: WebSocketTestSession) -> dict[str, object]:
    """The error frame itself; the resynchronising state after it is consumed."""
    message = frame(ws, "error")
    frame(ws)
    return message


def test_error_frames_name_the_action_and_request(auth_client: TestClient) -> None:
    with pair(auth_client, room(auth_client)) as (w, b):
        chat_id = str(uuid4())
        w.send_json({"type": "chat", "request_id": chat_id, "text": "hi"})
        for ws in (w, b):
            frame(ws)
            frame(ws, "chat")
        w.send_json({"type": "chat", "request_id": chat_id, "text": "changed"})
        assert error_reply(w) == {
            "type": "error",
            "code": "conflict",
            "message": "Request ID already used",
            "action": "chat",
            "request_id": chat_id,
        }
        illegal = move(0, "e2e5")
        w.send_json(illegal)
        assert error_reply(w) == {
            "type": "error",
            "code": "invalid",
            "message": "Invalid or illegal move",
            "action": "move",
            "request_id": illegal["request_id"],
        }
        for message in (
            {"type": "draw", "action": "accept"},
            {"type": "rematch", "action": "offer"},
        ):
            w.send_json(message)
            reply = error_reply(w)
            assert (reply["code"], reply["action"]) == ("conflict", message["type"])
            assert "request_id" not in reply
        # Frames that fail validation carry no action: there is nothing to route them to.
        for bad in (
            "not json",
            json.dumps({"type": "shout"}),
            json.dumps({"type": "resign", "x": 1}),
        ):
            w.send_text(bad)
            assert error_reply(w) == {
                "type": "error",
                "code": "invalid",
                "message": "Invalid message",
            }
        w.send_json(move(0, "e2e4"))
        both(w, b)
        w.send_json({"type": "resign"})
        both(w, b)
        w.send_json({"type": "resign"})
        reply = error_reply(w)
        assert (reply["code"], reply["action"]) == ("ended", "resign")
        assert "request_id" not in reply


def test_chat_rate_limit_error_names_the_request(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        for _ in range(5):
            w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "hello"})
            frame(w)
            frame(w, "chat")
        request_id = str(uuid4())
        w.send_json({"type": "chat", "request_id": request_id, "text": "hello"})
        reply = error_reply(w)
        assert (reply["code"], reply["action"], reply["request_id"]) == (
            "rate_limited",
            "chat",
            request_id,
        )


def race_frames(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    frames: list[tuple[str, UUID, games.ClientMessage]],
) -> None:
    """Run (game, user, message) frames through games.act() at once: each waits at the
    write lock for the others."""
    state = client.app.state  # type: ignore[attr-defined]
    original = games.locked_game
    waiting = len(frames)

    async def race() -> None:
        barrier = asyncio.Barrier(len(frames))

        async def gated(*args: object, **kwargs: object) -> Game:
            nonlocal waiting
            # Only the raced frames' write locks wait; the sockets' reads pass straight through.
            if kwargs.get("write") and waiting:
                waiting -= 1
                await asyncio.wait_for(barrier.wait(), timeout=5)
            return await original(*args, **kwargs)  # type: ignore[arg-type]

        monkeypatch.setattr(games, "locked_game", gated)

        async def send(game_id: str, user: UUID, message: games.ClientMessage) -> None:
            async with state.database.sessions() as session:
                await games.act(
                    session, state.security, state.database, UUID(game_id), user, message
                )

        await asyncio.gather(*(send(*sent) for sent in frames))

    assert client.portal is not None
    client.portal.call(race)


def rematch_seen(ws: WebSocketTestSession) -> str:
    """The rematch game this socket is sent once the race settles."""
    for _ in range(10):
        state = frame(ws)
        if state["rematch"]["game_id"] is not None:
            return str(state["rematch"]["game_id"])
    raise AssertionError("no rematch reached the socket")


@pytest.mark.parametrize("crossing", [False, True], ids=["accept-accept", "offer-offer"])
def test_simultaneous_rematch_frames_create_one_game(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch, crossing: bool
) -> None:
    game = finished_room(auth_client)
    game_id = game[0]
    white, black = user_id("whiteplayer"), user_id("blackplayer")
    if crossing:
        frames = [
            (white, games.RematchMessage(type="rematch", action="offer")),
            (black, games.RematchMessage(type="rematch", action="offer")),
        ]
    else:
        execute("UPDATE games SET rematch_offer_from='w' WHERE id=:id", id=game_id)
        accept = games.RematchMessage(type="rematch", action="accept")
        frames = [(black, accept), (black, accept)]
    assert create_game_charges(auth_client) == (1, 0)
    with pair(auth_client, game) as (w, b):
        race_frames(auth_client, monkeypatch, [(game_id, *sent) for sent in frames])
        [(count,)] = execute("SELECT count(*) FROM games")
        [(rematch_id, offer)] = execute(
            "SELECT rematch_game_id::text, rematch_offer_from FROM games WHERE id=:id",
            id=game_id,
        )
        assert (count, offer) == (2, None)
        assert game_row(rematch_id, "white_user_id, black_user_id, rated") == (
            black,
            white,
            False,
        )
        # Each player is charged once, for the one game that exists.
        assert create_game_charges(auth_client) == (2, 1)
        assert rematch_seen(w) == rematch_seen(b) == rematch_id


@pytest.mark.parametrize(
    ("ending", "plies"),
    [
        ("resignation", 2),
        ("resignation", 3),
        ("accept", 2),
        ("crossing", 2),
        ("checkmate", 3),
    ],
)
def test_final_snapshot_freezes_the_clock(auth_client: TestClient, ending: str, plies: int) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        line = (
            ["f2f3", "e7e5", "g2g4", "d8h4"] if ending == "checkmate" else ["e2e4", "e7e5", "g1f3"]
        )
        moves(w, b, line[:plies])
        mover = "w" if plies % 2 == 0 else "b"
        column = f"{'white' if mover == 'w' else 'black'}_remaining_ms"
        execute(
            f"UPDATE games SET turn_started_at=clock_timestamp()-interval '25 seconds', "
            f"{column}=180000 WHERE id=:id",
            id=game[0],
        )
        on_move, other = (w, b) if mover == "w" else (b, w)
        if ending == "resignation":
            on_move.send_json({"type": "resign"})
        elif ending == "checkmate":
            on_move.send_json(move(plies, line[plies]))
        else:
            other.send_json({"type": "draw", "action": "offer"})
            both(w, b)
            on_move.send_json(
                {"type": "draw", "action": "accept" if ending == "accept" else "offer"}
            )
        finals = both(w, b)
        expected = {"checkmate": "checkmate", "resignation": "resignation"}.get(ending, "agreement")
        [(white_ms, black_ms, elapsed, termination)] = execute(
            "SELECT white_remaining_ms, black_remaining_ms, "
            "EXTRACT(EPOCH FROM ended_at-turn_started_at), termination FROM games WHERE id=:id",
            id=game[0],
        )
        assert termination == expected
        persisted = {"w": white_ms, "b": black_ms}
        if ending != "checkmate":
            # The side on move is charged up to the ending's own timestamp.
            assert elapsed >= 25
            # Within 1 ms: the epoch arrives as a decimal; the server truncates a timedelta.
            assert abs(persisted[mover] - (180000 - int(float(elapsed) * 1000))) <= 1
        else:
            assert persisted[mover] <= 180000 - 25000
        for final in finals:
            assert final["termination"] == expected and final["clock"]["running"] is False
            assert (final["clock"]["white_ms"], final["clock"]["black_ms"]) == (white_ms, black_ms)
    # A later snapshot shows the same frozen balances.
    with connect(auth_client, game[0], game[1]) as again:
        clock = frame(again)["clock"]
        assert (clock["white_ms"], clock["black_ms"]) == (white_ms, black_ms)


def test_two_games_between_one_pair_rematch_at_once_without_deadlock(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, white_token, black_token = finished_room(auth_client)
    created = auth_client.post(
        "/api/v1/games", json={"opponent": "blackplayer"}, headers=bearer(white_token)
    )
    second = created.json()["id"]
    with pair(auth_client, (second, white_token, black_token)) as (w, b):
        w.send_json({"type": "resign"})
        both(w, b)
    white, black = user_id("whiteplayer"), user_id("blackplayer")
    # Swapped colours: charging white-then-black would lock the budgets in opposite orders.
    execute(
        "UPDATE games SET white_user_id=:black, black_user_id=:white WHERE id=:id",
        id=second,
        white=white,
        black=black,
    )
    execute("UPDATE games SET rematch_offer_from='w'")
    charge = games.charge_limit

    async def slow_charge(*args: Any) -> None:
        await charge(*args)
        # Each frame holds its first budget row while the other frame takes its own.
        await asyncio.sleep(0.2)

    monkeypatch.setattr(games, "charge_limit", slow_charge)
    accept = games.RematchMessage(type="rematch", action="accept")
    # Each offering player must be present.
    with (
        connect(auth_client, first, white_token) as one,
        connect(auth_client, second, black_token) as two,
    ):
        frame(one), frame(two)
        race_frames(auth_client, monkeypatch, [(first, black, accept), (second, white, accept)])
    assert execute("SELECT count(*) FROM games") == [(4,)]
    assert create_game_charges(auth_client) == (4, 2)


def test_refused_rematch_rolls_back_and_the_socket_survives(auth_client: TestClient) -> None:
    game = finished_room(auth_client)
    security = auth_client.app.state.security  # type: ignore[attr-defined]
    white_key = security.throttle_key("create-game", str(user_id("whiteplayer")))
    execute("UPDATE auth_throttles SET attempts=10 WHERE key=:key", key=white_key)
    with pair(auth_client, game) as (w, b):
        w.send_json({"type": "rematch", "action": "offer"})
        both(w, b)
        b.send_json({"type": "rematch", "action": "accept"})
        reply = frame(b, "error")
        assert (reply["code"], reply["action"]) == ("rate_limited", "rematch")
        assert frame(b)["rematch"] == {"offer_from": "w", "game_id": None}
        # Neither budget moved: the refused charge rolled back with the transaction.
        assert create_game_charges(auth_client) == (10, 0)
        assert execute("SELECT count(*) FROM games") == [(1,)]
        execute("UPDATE auth_throttles SET attempts=1 WHERE key=:key", key=white_key)
        b.send_json({"type": "rematch", "action": "accept"})
        assert both(w, b)[0]["rematch"]["game_id"] is not None
    assert create_game_charges(auth_client) == (2, 1)


@pytest.mark.parametrize("exhausted", ["opponent", "own"])
def test_rematch_refusal_says_whose_budget_ran_out(auth_client: TestClient, exhausted: str) -> None:
    game = finished_room(auth_client)
    white, black = user_id("whiteplayer"), user_id("blackplayer")
    # The sender's budget is charged first, so an exhausted opponent refuses the second
    # charge and the first must roll back with it.
    sender = min(white, black)
    empty = max(white, black) if exhausted == "opponent" else sender
    security = auth_client.app.state.security  # type: ignore[attr-defined]
    empty_key = security.throttle_key("create-game", str(empty))
    execute(
        "INSERT INTO auth_throttles (key, attempts, expires_at) "
        "VALUES (:key, 10, now() + interval '1 hour') "
        "ON CONFLICT (key) DO UPDATE SET attempts=10",
        key=empty_key,
    )
    before = create_game_charges(auth_client)
    execute(
        "UPDATE games SET rematch_offer_from=:offer WHERE id=:id",
        offer="b" if sender == white else "w",
        id=game[0],
    )
    with pair(auth_client, game) as (w, b):
        ws = w if sender == white else b
        ws.send_json({"type": "rematch", "action": "accept"})
        reply = frame(ws, "error")
        frame(ws)
    assert create_game_charges(auth_client) == before
    assert execute("SELECT count(*) FROM games") == [(1,)]
    message = (
        "Your opponent can't start another game right now. Try again later."
        if exhausted == "opponent"
        else "Too many attempts. Please try again later."
    )
    assert (reply["code"], reply["action"], reply["message"]) == (
        "rate_limited",
        "rematch",
        message,
    )


def test_flag_beats_a_rematch_frame(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def no_sweep(*args: object) -> None:
        return None

    # Only the rematch frame may settle the flag: a worker-finished game takes the offer.
    monkeypatch.setattr(clocks, "sweep_once", no_sweep)
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        expire_turn(game[0])
        b.send_json({"type": "rematch", "action": "offer"})
        state = error(b, "ended", skip_states=True)
        assert state["termination"] == "timeout"
    assert game_row(game[0], "status, result, rematch_offer_from") == ("finished", "0-1", None)
