import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from multiprocessing import active_children
from threading import Event
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.chess import Position, san
from app.chess.pgn import parse_pgn
from app.db.models import START_FEN
from app.services.computer import ComputerTurn
from tests.integration.test_games import ORIGIN, room
from tests.integration.test_matchmaking import bearer, execute, player, queue

GAMES = "/api/v1/games"
CREATE = f"{GAMES}/computer"
HISTORY = "/api/v1/history"


def create(client: TestClient, token: str, level: int = 1, *, color: str | None = None) -> str:
    body: dict[str, object] = {"level": level}
    if color is not None:
        body["color"] = color
    response = client.post(CREATE, headers=bearer(token), json=body)
    assert response.status_code == 201, response.text
    assert set(response.json()) == {"id"}
    return str(UUID(response.json()["id"]))


@contextmanager
def connect(client: TestClient, game_id: str, token: str) -> Iterator[WebSocketTestSession]:
    with client.websocket_connect(f"{GAMES}/{game_id}/ws", headers={"Origin": ORIGIN}) as ws:
        ws.send_json({"type": "auth", "token": token})
        yield ws


def move(version: int, uci: str) -> dict[str, object]:
    return {"type": "move", "version": version, "request_id": str(uuid4()), "uci": uci}


def state(ws: WebSocketTestSession, version: int) -> dict[str, Any]:
    message = ws.receive_json()
    assert message["type"] == "state" and message["version"] == version
    assert len(message["moves"]) == version
    return dict(message)


def test_computer_creation_auth_validation_and_shared_limit(auth_client: TestClient) -> None:
    assert auth_client.post(CREATE, json={"level": 1}).status_code == 401
    token = player(auth_client, "alice")
    other = player(auth_client, "bobby")
    for payload in (
        {},
        *({"level": value} for value in (0, 4, True, "1", 1.0, None)),
        {"level": 1, "color": "white"},
        {"level": 2, "color": None},
        {"level": 1, "rated": True},
        {"level": 3, "time_control": "1+0"},
    ):
        response = auth_client.post(CREATE, headers=bearer(token), json=payload)
        assert response.status_code == 422, payload
    assert execute("SELECT count(*) FROM games") == [(0,)]
    private = {"opponent": "bobby"}
    assert auth_client.post(GAMES, headers=bearer(token), json=private).status_code == 201
    for level in (1, 2, 3) * 3:
        create(auth_client, token, level)
    for path, body in ((GAMES, private), (CREATE, {"level": 1})):
        assert auth_client.post(path, headers=bearer(token), json=body).status_code == 429
    assert execute("SELECT count(*) FROM games") == [(10,)]
    create(auth_client, other)


def test_computer_game_only_accepts_the_participant(auth_client: TestClient) -> None:
    owner, stranger = (player(auth_client, name) for name in ("alice", "bobby"))
    game_id = create(auth_client, owner)
    ticket = f"{GAMES}/{game_id}/ticket"
    assert auth_client.get(ticket, headers=bearer(owner)).status_code == 200
    assert auth_client.get(ticket, headers=bearer(stranger)).status_code == 404
    # An outsider cannot distinguish a private game from a nonexistent one.
    errors = []
    for identifier in (game_id, str(uuid4())):
        with connect(auth_client, identifier, stranger) as ws:
            errors.append(ws.receive_json())
            with pytest.raises(WebSocketDisconnect) as denied:
                ws.receive_json()
            assert denied.value.code == 1008
    assert errors[0] == errors[1] and errors[0]["type"] == "error"
    with connect(auth_client, game_id, owner) as ws:
        assert state(ws, 0)["color"] == "w"
        execute("UPDATE refresh_sessions SET revoked_at=clock_timestamp()")
        ws.send_json(move(0, "e2e4"))
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4401
    assert auth_client.post(CREATE, headers=bearer(owner), json={"level": 2}).status_code == 401
    assert execute("SELECT count(*) FROM moves") == [(0,)]


@pytest.mark.parametrize(("color", "level"), [("w", 1), ("b", 2)])
def test_real_search_plays_legal_moves_and_reconnects(
    auth_client: TestClient, color: str, level: int
) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token, level, color=color)
    assert queue(auth_client, token, method="GET") == {"state": "idle"}
    with connect(auth_client, game_id, token) as ws:
        initial = ws.receive_json()
        if color == "b" and initial["version"] == 0:
            initial = state(ws, 1)
        version = 0 if color == "w" else 1
        assert initial["version"] == version and initial["color"] == color
        assert initial["ai_level"] == level and initial["opponent"] == "Computer"
        assert initial["rated"] is False
        assert initial["player_rating"] is initial["opponent_rating"] is None
        assert initial["player_avatar_key"] is initial["opponent_avatar_key"] is None
        assert initial["rating_change"] is None
        uci = "e2e4" if color == "w" else "e7e5"
        ws.send_json(move(version, uci))
        assert state(ws, version + 1)["moves"][-1]["uci"] == uci
        final = state(ws, version + 2)
        for snapshot in (initial, final):
            clock = snapshot["clock"]
            assert clock["timed"] is clock["running"] is False
            assert clock["first_move_ms"] is None

    position = Position.start()
    expected = []
    for ply, entry in enumerate(final["moves"], 1):
        notation = san(position, entry["uci"])
        assert notation == entry["san"]
        position = position.play(entry["uci"])
        expected.append((ply, entry["uci"], notation, position.fen()))
    assert position.fen() == final["position"]["fen"] and position.turn == color
    assert execute("SELECT ply,uci,san,fen_after FROM moves ORDER BY ply") == expected
    assert execute(
        "SELECT kind,ai_level,version,current_fen,turn_started_at,first_move_deadline,"
        "white_user_id IS NULL,black_user_id IS NULL FROM games"
    ) == [("computer", level, version + 2, position.fen(), None, None, color == "b", color == "w")]
    with connect(auth_client, game_id, token) as ws:
        restored = state(ws, version + 2)
        assert restored["moves"] == final["moves"] and restored["position"] == final["position"]


def test_multiplayer_socket_responds_during_real_hard_search(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    game_id, white, _ = room(auth_client)
    computer = auth_client.app.state.computer_player
    original_search = computer.search
    started, finished = Event(), Event()
    previous_children = set(active_children())

    async def observed_search(turn: ComputerTurn) -> str | None:
        started.set()
        try:
            return await original_search(turn)
        finally:
            finished.set()

    monkeypatch.setattr(computer, "search", observed_search)
    with connect(auth_client, game_id, white) as live:
        assert state(live, 0)["ai_level"] is None
        ai_game = create(auth_client, white, 3)
        with connect(auth_client, ai_game, white) as ai:
            state(ai, 0)
            ai.send_json(move(0, "e2e4"))
            state(ai, 1)
            assert started.wait(5)
            live.send_json(move(0, "d2d4"))
            assert state(live, 1)["moves"][0]["san"] == "d4"
            assert not finished.is_set()
            assert set(active_children()) - previous_children
            state(ai, 2)
            assert finished.is_set()


def test_duplicate_and_out_of_turn_requests_during_search(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token)
    started, release = Event(), Event()
    calls: list[ComputerTurn] = []

    async def delayed(turn: ComputerTurn) -> str:
        calls.append(turn)
        started.set()
        assert await asyncio.to_thread(release.wait, 5)
        return "e7e5"

    monkeypatch.setattr(auth_client.app.state.computer_player, "search", delayed)
    with connect(auth_client, game_id, token) as ws:
        state(ws, 0)
        request = move(0, "e2e4")
        ws.send_json(request)
        state(ws, 1)
        try:
            assert started.wait(5)
            # Search must not hold a database lock across computation.
            assert execute("SELECT version FROM games FOR UPDATE NOWAIT") == [(1,)]
            with connect(auth_client, game_id, token) as another:
                state(another, 1)
                another.send_json(request)
                state(another, 1)
                another.send_json(move(1, "c7c5"))
                assert another.receive_json()["type"] == "error"
                state(another, 1)
        finally:
            release.set()
        final = state(ws, 2)
        assert [entry["san"] for entry in final["moves"]] == ["e4", "e5"]
        ws.send_json(move(0, "g1f3"))
        assert ws.receive_json()["type"] == "error"
        state(ws, 2)
    assert calls == [ComputerTurn(UUID(game_id), 1, Position.start().play("e2e4").fen(), 1)]
    assert execute("SELECT count(*) FROM moves") == [(2,)]


@pytest.mark.parametrize("failure", [None, RuntimeError("worker unavailable")])
def test_reconnect_resumes_failed_search(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch, failure: Exception | None
) -> None:
    token = player(auth_client, "alice")
    computer = auth_client.app.state.computer_player
    failed = Event()

    async def unavailable(turn: ComputerTurn) -> None:
        failed.set()
        if failure is not None:
            raise failure

    game_id = create(auth_client, token)
    with monkeypatch.context() as scoped:
        scoped.setattr(computer, "search", unavailable)
        with connect(auth_client, game_id, token) as ws:
            state(ws, 0)
            ws.send_json(move(0, "e2e4"))
            state(ws, 1)
            assert failed.wait(5)
    assert execute("SELECT version,ply_count FROM games") == [(1, 1)]
    monkeypatch.setattr(computer, "search", AsyncMock(return_value="c7c5"))
    with connect(auth_client, game_id, token) as ws:
        state(ws, 1)
        assert state(ws, 2)["moves"][-1]["san"] == "c5"


def test_commit_revalidates_job_and_allows_only_one_concurrent_writer(
    auth_client: TestClient,
) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token)
    computer = auth_client.app.state.computer_player
    turn = ComputerTurn(UUID(game_id), 0, START_FEN, 1)
    assert auth_client.portal is not None
    commit = computer.commit
    assert auth_client.portal.call(commit, turn, "e2e4") is False  # Human's turn
    # Change seats off-line to prepare a computer turn without opening a socket.
    execute("UPDATE games SET black_user_id=white_user_id, white_user_id=NULL")
    for stale in (
        replace(turn, game_id=uuid4()),
        replace(turn, version=1),
        replace(turn, fen=START_FEN.replace("0 1", "1 1")),
        replace(turn, level=2),
    ):
        assert auth_client.portal.call(commit, stale, "e2e4") is False
    assert auth_client.portal.call(commit, turn, "e2e5") is False
    assert execute("SELECT count(*) FROM moves") == [(0,)]

    async def contend() -> list[bool]:
        return await asyncio.gather(commit(turn, "e2e4"), commit(turn, "d2d4"))

    assert sorted(auth_client.portal.call(contend)) == [False, True]
    assert execute("SELECT version,ply_count FROM games") == [(1, 1)]
    assert execute("SELECT count(*) FROM moves") == [(1,)]
    assert auth_client.portal.call(commit, turn, "e2e4") is False


def test_connected_game_retries_when_worker_capacity_returns(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token)
    computer = auth_client.app.state.computer_player
    schedule = computer.schedule
    attempts: list[ComputerTurn] = []

    def busy_once(turn: ComputerTurn) -> bool:
        attempts.append(turn)
        return False if len(attempts) == 1 else schedule(turn)

    monkeypatch.setattr(computer, "schedule", busy_once)
    monkeypatch.setattr(computer, "search", AsyncMock(return_value="e7e5"))
    with connect(auth_client, game_id, token) as ws:
        state(ws, 0)
        ws.send_json(move(0, "e2e4"))
        state(ws, 1)
        assert state(ws, 2)["moves"][-1]["san"] == "e5"
    assert len(attempts) >= 2 and attempts[0] == attempts[1]


def test_fifty_move_draw_on_computer_reply(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token)
    execute(
        "UPDATE games SET initial_fen=:fen, current_fen=:fen",
        fen="4k3/8/8/8/8/8/R7/4K3 w - - 98 1",
    )
    monkeypatch.setattr(
        auth_client.app.state.computer_player, "search", AsyncMock(return_value="e8d8")
    )
    with connect(auth_client, game_id, token) as ws:
        state(ws, 0)
        ws.send_json(move(0, "a2a3"))
        assert state(ws, 1)["result"] == "*"
        final = state(ws, 2)
        assert final["result"] == "1/2-1/2" and final["position"]["ending"] == "fifty_move"
    assert execute("SELECT version,termination,status FROM games") == [
        (2, "fifty_move", "finished")
    ]


def test_no_computer_move_after_game_has_ended(auth_client: TestClient) -> None:
    game_id = create(auth_client, player(auth_client, "alice"))
    execute(
        "UPDATE games SET black_user_id=white_user_id, white_user_id=NULL, status='aborted', "
        "termination='aborted', ended_at=clock_timestamp()"
    )
    turn = ComputerTurn(UUID(game_id), 0, START_FEN, 1)
    assert auth_client.portal is not None
    assert (
        auth_client.portal.call(auth_client.app.state.computer_player.commit, turn, "e2e4") is False
    )
    assert execute("SELECT count(*) FROM moves") == [(0,)]


@pytest.mark.parametrize(
    ("color", "line", "result", "ending"),
    [
        ("w", ["f2f3", "e7e5", "g2g4", "d8h4"], "0-1", "checkmate"),
        ("b", ["f2f3", "e7e5", "g2g4", "d8h4"], "0-1", "checkmate"),
        ("w", ["g1f3", "g8f6", "f3g1", "f6g8"] * 2, "1/2-1/2", "repetition"),
    ],
)
def test_computer_game_endings_are_private_replayable_and_unrated(
    auth_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    color: str,
    line: list[str],
    result: str,
    ending: str,
) -> None:
    token, other = (player(auth_client, name) for name in ("alice", "bobby"))
    bot = AsyncMock(side_effect=lambda turn: line[turn.version])
    monkeypatch.setattr(auth_client.app.state.computer_player, "search", bot)
    game_id = create(auth_client, token, color=color)
    replay = f"{HISTORY}/online/{game_id}"
    assert auth_client.get(replay, headers=bearer(token)).status_code == 404
    with connect(auth_client, game_id, token) as ws:
        snapshot = ws.receive_json()
        for version, uci in enumerate(line):
            if version < snapshot["version"]:  # The computer may have opened before connection.
                continue
            if (version % 2 == 0) == (color == "w"):
                ws.send_json(move(version, uci))
            snapshot = state(ws, version + 1)
            assert snapshot["moves"][-1]["uci"] == uci
        assert snapshot["result"] == result and snapshot["position"]["ending"] == ending
        assert snapshot["position"]["legal_moves"] == []
        assert snapshot["rating_change"] is None
    assert bot.await_count == len(line) // 2
    assert execute("SELECT status,result,termination,ended_at IS NOT NULL FROM games") == [
        ("finished", result, ending, True)
    ]
    assert execute("SELECT count(*) FROM rating_changes") == [(0,)]
    assert execute("SELECT rating,wins,losses,draws FROM user_ratings") == [(1200, 0, 0, 0)] * 6
    assert auth_client.get(HISTORY, headers=bearer(other)).json()["items"] == []
    for path in (replay, f"{replay}/pgn"):
        assert auth_client.get(path, headers=bearer(other)).status_code == 404
    (item,) = auth_client.get(HISTORY, headers=bearer(token)).json()["items"]
    assert item["source"] == "online" and item["id"] == game_id
    assert item["rated"] is False and item["time_control"] is None
    assert item["rating_before"] is item["rating_after"] is None
    seats = ("alice", "Computer") if color == "w" else ("Computer", "alice")
    assert (item["white"], item["black"]) == seats
    detail = auth_client.get(replay, headers=bearer(token)).json()
    assert detail["moves"][-1]["fen_after"] == snapshot["position"]["fen"]
    headers = detail["headers"]
    assert (headers["White"], headers["Black"]) == seats
    assert headers["TimeControl"] == "-" and "WhiteElo" not in headers and "BlackElo" not in headers
    pgn = parse_pgn(auth_client.get(f"{replay}/pgn", headers=bearer(token)).text)
    assert pgn.result == result and [entry.uci for entry in pgn.moves] == line
