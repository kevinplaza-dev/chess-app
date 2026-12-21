"""Watch links and the read-only spectator socket."""

import hashlib
import logging
import os
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.api import watch
from tests.integration.helpers import (
    bearer,
    both,
    closed_with,
    connect,
    execute,
    fast_clock,
    frame,
    game_row,
    move,
    pair,
    player,
    room,
    send_raw,
    user_id,
)

# Every key path a spectator may ever see; anything else is a leak.
ALLOWED = {
    "type",
    "id",
    "version",
    "activity_version",
    "status",
    "result",
    "termination",
    "white",
    "white.username",
    "white.rating",
    "white.avatar_key",
    "black",
    "black.username",
    "black.rating",
    "black.avatar_key",
    "clock",
    "clock.white_ms",
    "clock.black_ms",
    "clock.running",
    "clock.first_move_ms",
    "clock.timed",
    "clock.initial_ms",
    "clock.increment_ms",
    "position",
    "position.fen",
    "position.board",
    "position.turn",
    "position.check",
    "position.ending",
    "moves",
    "moves[].uci",
    "moves[].san",
}


def paths(value: Any, prefix: str = "") -> set[str]:
    found: set[str] = set()
    if isinstance(value, dict):
        for key, item in value.items():
            path = f"{prefix}.{key}" if prefix else key
            found |= {path} | paths(item, path)
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, dict | list):
                found |= paths(item, prefix + "[]")
    return found


def link(client: TestClient, game_id: str, token: str, method: str = "POST") -> Any:
    return client.request(method, f"/api/v1/games/{game_id}/watch-link", headers=bearer(token))


def new_key(client: TestClient, game_id: str, token: str) -> str:
    response = link(client, game_id, token)
    assert response.status_code == 201, response.text
    assert response.headers["cache-control"] == "no-store"
    return str(response.json()["key"])


@contextmanager
def watcher(
    client: TestClient, game_id: str, token: str, key: str
) -> Iterator[WebSocketTestSession]:
    with client.websocket_connect(f"/api/v1/games/{game_id}/watch") as ws:
        ws.send_json({"type": "auth", "token": token, "watch_key": key})
        yield ws


def watched(ws: WebSocketTestSession, **expected: Any) -> dict[str, Any]:
    """The next spectator state matching `expected`; activity may add states in between."""
    for _ in range(10):
        state = frame(ws)
        if all(state[name] == value for name, value in expected.items()):
            return state
    raise AssertionError(f"no state with {expected}")


def test_only_players_manage_the_link(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    outsider = player(auth_client, "spectator")
    assert auth_client.post(f"/api/v1/games/{game_id}/watch-link").status_code == 401
    for method in ("POST", "DELETE"):
        assert link(auth_client, game_id, outsider, method).status_code == 404
        assert link(auth_client, str(uuid4()), white, method).status_code == 404
    assert execute("SELECT watch_key_hash, activity_version FROM games") == [(None, 0)]

    with pair(auth_client, (game_id, white, black)) as (w, b):
        first = new_key(auth_client, game_id, white)
        assert len(first) == 43
        a, c = both(w, b)
        assert a["watchable"] and c["watchable"]
        assert (a["version"], a["activity_version"]) == (0, 3)
        second = new_key(auth_client, game_id, black)
        assert second != first
        assert both(w, b)[0]["activity_version"] == 4
        [(stored,)] = execute("SELECT watch_key_hash FROM games")
        assert stored == hashlib.sha256(second.encode()).hexdigest()
        assert link(auth_client, game_id, white, "DELETE").status_code == 204
        a, _ = both(w, b)
        assert not a["watchable"] and a["activity_version"] == 5
        # A move prepared before the link changes still applies.
        w.send_json(move(0, "e2e4"))
        assert both(w, b)[0]["version"] == 1
    assert execute("SELECT watch_key_hash FROM games") == [(None,)]


def test_link_changes_share_the_game_action_limit(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    for _ in range(20):
        assert link(auth_client, game_id, white).status_code == 201
    assert link(auth_client, game_id, white).status_code == 429
    assert link(auth_client, game_id, white, "DELETE").status_code == 429
    with connect(auth_client, game_id, white) as w:
        frame(w)
        w.send_json({"type": "draw", "action": "offer"})
        assert frame(w, "error")["code"] == "rate_limited"


def test_wrong_missing_and_unknown_close_alike(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    game_id, white, _ = room(auth_client)
    viewer = player(auth_client, "spectator")
    calls: list[int] = []
    compare = watch.compare_digest

    def counted(a: str, b: str) -> bool:
        calls.append(1)
        return compare(a, b)

    monkeypatch.setattr(watch, "compare_digest", counted)
    # Watching off, then an unknown game, then a wrong key.
    for target in (game_id, str(uuid4()), game_id):
        calls.clear()
        with watcher(auth_client, target, viewer, "not-the-key") as ws:
            closed_with(ws, 1008)
        assert calls == [1]
        new_key(auth_client, game_id, white)
    for bad in (
        {"type": "auth", "token": viewer},
        {"type": "auth", "token": viewer, "watch_key": 1},
        {"type": "auth", "token": viewer, "watch_key": "x", "extra": 1},
    ):
        with auth_client.websocket_connect(f"/api/v1/games/{game_id}/watch") as ws:
            ws.send_json(bad)
            closed_with(ws, 1008)
    key = new_key(auth_client, game_id, white)
    with watcher(auth_client, game_id, "invalid", key) as ws:
        closed_with(ws, 4401)
    with pytest.raises(WebSocketDisconnect):
        with auth_client.websocket_connect(
            f"/api/v1/games/{game_id}/watch", headers={"Origin": "https://evil.example"}
        ):
            pass
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.spectator_connections == 0


def test_spectator_sees_moves_with_an_allowlisted_payload(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    with watcher(auth_client, game_id, viewer, key) as ws:
        first = frame(ws)
        assert first["white"] == {"username": "whiteplayer", "rating": 1200, "avatar_key": None}
        assert first["black"] == {"username": "blackplayer", "rating": 1200, "avatar_key": None}
        assert (first["version"], first["moves"]) == (0, [])
        with pair(auth_client, (game_id, white, black)) as (w, b):
            w.send_json(move(0, "e2e4"))
            both(w, b)
            state = watched(ws, version=1)
            assert state["moves"] == [{"uci": "e2e4", "san": "e4"}]
            assert "legal_moves" not in state["position"]
            b.send_json(move(1, "e7e5"))
            both(w, b)
            assert watched(ws, version=2)["moves"][1] == {"uci": "e7e5", "san": "e5"}
            activity = state["activity_version"]
            w.send_json({"type": "chat", "request_id": str(uuid4()), "text": "hello"})
            both(w, b)
            frame(w, "chat")
            frame(b, "chat")
            # Chat bumps activity_version; the spectator gets state, never the chat.
            chatted = watched(ws, activity_version=activity + 1)
            w.send_json({"type": "resign"})
            both(w, b)
            ended = watched(ws, status="finished")
        assert (ended["result"], ended["termination"]) == ("0-1", "resignation")
        assert paths(first) == ALLOWED - {"moves[].uci", "moves[].san"}
        for payload in (state, chatted, ended):
            assert paths(payload) == ALLOWED
        text_ = str(ended)
        for secret in (str(user_id("whiteplayer")), str(user_id("blackplayer")), "request_id"):
            assert secret not in text_


def test_rotation_and_delete_drop_watchers_at_once(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    viewer = player(auth_client, "spectator")
    for change in ("rotate", "delete"):
        key = new_key(auth_client, game_id, white)
        with watcher(auth_client, game_id, viewer, key) as ws:
            frame(ws)
            started = time.monotonic()
            if change == "rotate":
                new_key(auth_client, game_id, black)
            else:
                assert link(auth_client, game_id, black, "DELETE").status_code == 204
            closed_with(ws, 4403)
            # Under the 5 s fallback poll, so only the notification can explain it.
            assert time.monotonic() - started < 4
        with watcher(auth_client, game_id, viewer, key) as ws:
            closed_with(ws, 1008)
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.game_notifications.subscribers == {}


def test_key_never_reaches_logs_or_urls(
    auth_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    for name in ("app", "uvicorn", "uvicorn.access", "uvicorn.error", "fastapi", "httpx"):
        caplog.set_level(logging.DEBUG, logger=name)
    game_id, white, black = room(auth_client)
    keys = [new_key(auth_client, game_id, white)]
    viewer = player(auth_client, "spectator")
    url = f"/api/v1/games/{game_id}/watch"
    with watcher(auth_client, game_id, viewer, keys[0]) as ws:
        frame(ws)
        with pair(auth_client, (game_id, white, black)) as (w, b):
            w.send_json(move(0, "e2e4"))
            both(w, b)
            watched(ws, version=1)
            keys.append(new_key(auth_client, game_id, black))
            closed_with(ws, 4403)
    with watcher(auth_client, game_id, viewer, keys[0]) as ws:
        closed_with(ws, 1008)
    assert link(auth_client, game_id, white, "DELETE").status_code == 204
    assert caplog.records, "expected some log output to inspect"
    logged = caplog.text + "".join(repr(record.__dict__) for record in caplog.records)
    for key in keys:
        assert key not in logged and key not in url
        assert hashlib.sha256(key.encode()).hexdigest() not in logged


def test_spectator_and_per_user_caps(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    state = auth_client.app.state
    # Two player sockets and two spectator sockets fill the player's four slots.
    with connect(auth_client, game_id, white) as p1, connect(auth_client, game_id, white) as p2:
        frame(p1)
        frame(p2)
        with (
            watcher(auth_client, game_id, white, key) as s1,
            watcher(auth_client, game_id, white, key) as s2,
        ):
            frame(s1)
            frame(s2)
            assert state.game_connections == {str(user_id("whiteplayer")): 4}
            assert state.spectator_connections == 2
            with watcher(auth_client, game_id, white, key) as extra:
                closed_with(extra, 1013)
            with connect(auth_client, game_id, white) as extra:
                closed_with(extra, 1013)
    # Spectators may use 64 of the 128 slots; players keep the rest.
    state.spectator_connections = 63
    with watcher(auth_client, game_id, viewer, key) as ws:
        frame(ws)
        assert state.spectator_connections == 64
        with pytest.raises(WebSocketDisconnect) as refused:
            with watcher(auth_client, game_id, viewer, key):
                pass
        assert refused.value.code == 1013
        with connect(auth_client, game_id, white) as player_ws:
            assert frame(player_ws)["color"] == "w"
    assert state.spectator_connections == 63
    state.spectator_connections = 0
    state.game_connections["filler"] = 128
    try:
        with pytest.raises(WebSocketDisconnect) as refused:
            with watcher(auth_client, game_id, viewer, key):
                pass
        assert refused.value.code == 1013
    finally:
        del state.game_connections["filler"]
    assert state.game_connections == {} and state.spectator_connections == 0


def test_watchers_take_no_row_lock(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    engine = create_engine(os.environ["TEST_DATABASE_URL"])
    try:
        with watcher(auth_client, game_id, viewer, key) as ws:
            frame(ws)
            with engine.connect() as connection, connection.begin():
                # A writer holds the game row (as a move does); spectators still read.
                connection.execute(
                    text("SELECT 1 FROM games WHERE id=:id FOR UPDATE"), {"id": game_id}
                )
                with (
                    ThreadPoolExecutor(1) as pool,
                    watcher(auth_client, game_id, viewer, key) as second,
                ):
                    assert pool.submit(frame, second).result(timeout=5)["version"] == 0
            # And a move goes through while watchers are connected and reading.
            with pair(auth_client, (game_id, white, black)) as (w, b):
                w.send_json(move(0, "e2e4"))
                assert both(w, b)[0]["version"] == 1
                watched(ws, version=1)
    finally:
        engine.dispose()


def test_watchers_close_after_the_game_ends(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    game_id, white, black = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    monkeypatch.setattr(watch, "ENDED_GRACE_SECONDS", 1)
    with watcher(auth_client, game_id, viewer, key) as ws:
        assert frame(ws)["status"] == "active"
        with pair(auth_client, (game_id, white, black)) as (w, _):
            w.send_json({"type": "resign"})
            watched(ws, status="aborted")
            started = time.monotonic()
            closed_with(ws, 1000)
            assert 0.5 < time.monotonic() - started < 3
    monkeypatch.setattr(watch, "ENDED_GRACE_SECONDS", 0)
    with watcher(auth_client, game_id, viewer, key) as ws:
        assert frame(ws)["termination"] == "aborted"
        closed_with(ws, 1000)
    assert auth_client.app.state.spectator_connections == 0


def test_rate_limit_and_timeouts_close_as_try_again(auth_client: TestClient) -> None:
    """1008 means "this link is no longer valid" to the page; busy or slow is 1013."""
    game_id, white, _ = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    # No auth frame within 5 s.
    with auth_client.websocket_connect(f"/api/v1/games/{game_id}/watch") as ws:
        closed_with(ws, 1013)
    throttle = auth_client.app.state.security.throttle_key("ws-open", "testclient")
    assert execute(
        "UPDATE auth_throttles SET attempts=60 WHERE key=:key RETURNING key", key=throttle
    ) == [(throttle,)]
    with pytest.raises(WebSocketDisconnect) as refused:
        with watcher(auth_client, game_id, viewer, key):
            pass
    assert refused.value.code == 1013
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.spectator_connections == 0


def test_spectator_seats_carry_avatar_keys(auth_client: TestClient) -> None:
    game_id, white, _black = room(auth_client)
    execute("UPDATE users SET avatar_key = :key WHERE username = 'blackplayer'", key="ab" * 8)
    key = new_key(auth_client, game_id, white)
    with watcher(auth_client, game_id, player(auth_client, "spectator"), key) as ws:
        first = frame(ws)
        assert first["white"]["avatar_key"] is None
        assert first["black"]["avatar_key"] == "ab" * 8


@pytest.mark.parametrize("payload", ['{"type": "resign"}', b"\x00"])
def test_a_spectator_frame_closes_the_socket(auth_client: TestClient, payload: str | bytes) -> None:
    game_id, white, _ = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    with watcher(auth_client, game_id, viewer, key) as ws:
        frame(ws)
        send_raw(ws, payload)
        closed_with(ws, 1008)
    assert game_row(game_id, "status") == ("active",)
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.spectator_connections == 0


def test_idle_spectators_get_a_heartbeat(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    game_id, white, _ = room(auth_client)
    key = new_key(auth_client, game_id, white)
    viewer = player(auth_client, "spectator")
    fast_clock(monkeypatch, watch)
    with watcher(auth_client, game_id, viewer, key) as ws:
        assert frame(ws)["version"] == 0
        assert ws.receive_json() == {"type": "heartbeat"}


def test_a_rotation_just_before_the_shared_load_still_closes(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The link changes after the spectator's own check but before the shared snapshot:
    the hash returned with that snapshot is checked too, so no state is sent."""
    game_id, white, _ = room(auth_client)
    viewer = player(auth_client, "spectator")
    key = new_key(auth_client, game_id, white)
    load = watch._load_public_state

    async def rotated_first(database: Any, game: Any) -> Any:
        execute(
            "UPDATE games SET watch_key_hash=:value WHERE id=:id",
            value=watch.key_hash("rotated"),
            id=game_id,
        )
        return await load(database, game)

    monkeypatch.setattr(watch, "_load_public_state", rotated_first)
    with watcher(auth_client, game_id, viewer, key) as ws:
        # The very first frame is the close: not one state from the rotated snapshot.
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4403
    assert auth_client.app.state.database.spectator_loads == {}
