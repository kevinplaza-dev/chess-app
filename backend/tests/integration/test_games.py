from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from starlette.websockets import WebSocketDisconnect

from app.services.games import TERMINATIONS
from tests.integration.helpers import bearer, connect, execute, move, mutation, player, room


def test_socket_moves_reconnect_and_duplicate(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    with connect(auth_client, game_id, white) as w:
        assert w.receive_json()["version"] == 0
        with connect(auth_client, game_id, black) as b:
            assert b.receive_json()["color"] == "b"
            # Black coming online reaches White at once.
            assert w.receive_json()["presence"] == {"white": True, "black": True}
            b.send_json(move(0, "e7e5"))
            assert b.receive_json()["type"] == "error"
            assert b.receive_json()["version"] == 0
            message = move(0, "e2e4")
            w.send_json(message)
            assert w.receive_json()["moves"][0]["san"] == "e4"
            assert b.receive_json()["version"] == 1
            w.send_json(message)
            assert w.receive_json()["version"] == 1
            b.send_json(move(0, "e7e5"))
            assert b.receive_json()["type"] == "error"
            assert b.receive_json()["version"] == 1
            b.send_json(move(1, "e7e5"))
            assert b.receive_json()["version"] == 2
            assert w.receive_json()["version"] == 2
    with connect(auth_client, game_id, white) as ws:
        state = ws.receive_json()
        assert state["version"] == 2
        assert [m["san"] for m in state["moves"]] == ["e4", "e5"]


def test_socket_origin_auth_membership(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    url = f"/api/v1/games/{game_id}/ws"
    with pytest.raises(WebSocketDisconnect):
        with auth_client.websocket_connect(url, headers={"Origin": "https://evil.example"}):
            pass
    with connect(auth_client, game_id, "invalid") as ws:
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    outsider = player(auth_client, "outsider")
    ticket = f"/api/v1/games/{game_id}/ticket"
    assert auth_client.get(ticket, headers=bearer(outsider)).status_code == 404
    response = auth_client.get(ticket, headers=bearer(white))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"


def test_auto_repetition_persisted(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    with connect(auth_client, game_id, white) as w:
        w.receive_json()
        with connect(auth_client, game_id, black) as b:
            b.receive_json()
            assert w.receive_json()["presence"]["black"] is True
            for version, uci in enumerate(["g1f3", "g8f6", "f3g1", "f6g8"] * 2):
                (w if version % 2 == 0 else b).send_json(move(version, uci))
                state = w.receive_json()
                assert b.receive_json()["version"] == version + 1
            assert state["result"] == "1/2-1/2"
            assert state["position"]["ending"] == "repetition"
            assert state["position"]["legal_moves"] == []


@pytest.mark.parametrize("reason", list(TERMINATIONS))
def test_all_engine_terminations_fit_database(auth_client: TestClient, reason: str) -> None:
    game_id, _, _ = room(auth_client)
    execute(
        "UPDATE games SET status='finished', result=:result, "
        "termination=:reason, ended_at=now() WHERE id=:id",
        id=game_id,
        reason=TERMINATIONS[reason],
        result="1-0" if reason == "checkmate" else "1/2-1/2",
    )


def test_two_connections_race_same_move(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    message = move(0, "e2e4")

    def send() -> int:
        with connect(auth_client, game_id, white) as ws:
            ws.receive_json()
            ws.send_json(message)
            return int(ws.receive_json()["version"])

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(lambda _: send(), range(2))) == [1, 1]
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.game_notifications.subscribers == {}


@pytest.mark.parametrize("send_move", [False, True])
def test_socket_teardown_releases_slots_and_subscriptions(
    auth_client: TestClient, send_move: bool
) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        assert ws.receive_json()["version"] == 0
        if send_move:
            ws.send_json(move(0, "e2e4"))
            # Exit immediately, without waiting for a move acknowledgement.
    assert auth_client.app.state.game_connections == {}
    assert auth_client.app.state.game_notifications.subscribers == {}


@pytest.mark.parametrize("binary", [False, True])
def test_bad_frames_close_cleanly(auth_client: TestClient, binary: bool) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        ws.receive_json()
        if binary:
            ws.send_bytes(b"invalid")
        else:
            ws.send_text("x" * 1025)
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008


def test_revoked_session_disconnects(auth_client: TestClient) -> None:
    game_id, _, black = room(auth_client)
    with connect(auth_client, game_id, black) as ws:
        ws.receive_json()
        assert mutation(auth_client, "logout").status_code == 200
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4401


def test_fifty_move_draw_after_accepted_move(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    # Seed a legal pre-game fixture; public room creation never accepts custom FEN.
    execute(
        "UPDATE games SET initial_fen=:fen, current_fen=:fen WHERE id=:id",
        fen="4k3/8/8/8/8/8/R7/4K3 w - - 99 1",
        id=game_id,
    )
    with connect(auth_client, game_id, white) as ws:
        ws.receive_json()
        ws.send_json(move(0, "a2a3"))
        state = ws.receive_json()
        assert state["result"] == "1/2-1/2"
        assert state["position"]["ending"] == "fifty_move"


def test_failed_commit_does_not_poison_engine_cache(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import games

    game_id, white, _ = room(auth_client)

    async def fail_notification(*args: object) -> None:
        # play() has already advanced the engine and flushed the move row here.
        raise SQLAlchemyError("Simulated failure before commit")

    with monkeypatch.context() as scoped:
        with connect(auth_client, game_id, white) as ws:
            assert ws.receive_json()["version"] == 0
            # Patch after joining: presence also notifies through games.touch_activity.
            scoped.setattr(games, "notify_transaction", fail_notification)
            ws.send_json(move(0, "e2e4"))
            with pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_json()
            assert closed.value.code == 1013
    with connect(auth_client, game_id, white) as ws:
        state = ws.receive_json()
        assert state["version"] == 0
        assert state["moves"] == []
        ws.send_json(move(0, "d2d4"))
        state = ws.receive_json()
        assert state["version"] == 1
        assert [played["uci"] for played in state["moves"]] == ["d2d4"]


def test_state_carries_avatar_keys(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        state = ws.receive_json()
        assert state["player_avatar_key"] is state["opponent_avatar_key"] is None
    execute("UPDATE users SET avatar_key = :key WHERE username = 'blackplayer'", key="cd" * 8)
    for token, mine, theirs in ((white, None, "cd" * 8), (black, "cd" * 8, None)):
        with connect(auth_client, game_id, token) as ws:
            state = ws.receive_json()
            assert (state["player_avatar_key"], state["opponent_avatar_key"]) == (mine, theirs)
