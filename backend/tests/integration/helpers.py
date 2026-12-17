"""Helpers shared by the integration test modules.

Test modules import from here, never from each other. The auth_client fixture already
sends the allowed Origin on every request, WebSocket upgrades included.
"""

import os
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import create_engine, text
from starlette.testclient import WebSocketTestSession

# Database


def execute(sql: str, **parameters: object) -> list[tuple[Any, ...]]:
    engine = create_engine(os.environ["TEST_DATABASE_URL"])
    try:
        with engine.begin() as connection:
            result = connection.execute(text(sql), parameters)
            return [tuple(row) for row in result] if result.returns_rows else []
    finally:
        engine.dispose()


def user_id(name: str) -> UUID:
    return UUID(str(execute("SELECT id FROM users WHERE username=:name", name=name)[0][0]))


def game_row(game_id: str, columns: str) -> tuple[Any, ...]:
    return execute(f"SELECT {columns} FROM games WHERE id=:id", id=game_id)[0]


def rating_rows(speed: str = "blitz") -> list[tuple[Any, ...]]:
    return execute(
        "SELECT rating, wins, losses, draws FROM user_ratings WHERE speed=:speed ORDER BY rating",
        speed=speed,
    )


def seed_player(
    name: str,
    rating: int = 1200,
    *,
    wins: int = 1,
    losses: int = 0,
    draws: int = 0,
    speed: str = "blitz",
    active: bool = True,
) -> None:
    """Insert a player straight into the database (registering dozens would hit rate limits)."""
    execute(
        "INSERT INTO users(id,username,email,password_hash,is_active) "
        "VALUES (gen_random_uuid(),:name,:email,repeat('x',60),:active)",
        email=f"{name}@example.com",
        name=name,
        active=active,
    )
    execute(
        "INSERT INTO user_ratings(user_id,speed) "
        "SELECT id, s FROM users, unnest(ARRAY['bullet','blitz','rapid']) s WHERE username=:name",
        name=name,
    )
    set_rating(name, rating, wins=wins, losses=losses, draws=draws, speed=speed)


def set_rating(
    name: str,
    rating: int,
    *,
    wins: int = 1,
    losses: int = 0,
    draws: int = 0,
    speed: str = "blitz",
) -> None:
    execute(
        "UPDATE user_ratings SET rating=:rating,wins=:wins,losses=:losses,draws=:draws "
        "WHERE speed=:speed AND user_id=(SELECT id FROM users WHERE username=:name)",
        rating=rating,
        wins=wins,
        losses=losses,
        draws=draws,
        speed=speed,
        name=name,
    )


# HTTP


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def mutation(client: TestClient, action: str, data: dict[str, str] | None = None) -> Response:
    csrf = client.get("/api/v1/auth/csrf")
    assert csrf.status_code == 200
    return client.post(
        f"/api/v1/auth/{action}",
        json=data,
        headers={"X-CSRF-Token": csrf.json()["csrf_token"]},
    )


def register(client: TestClient, name: str) -> str:
    response = mutation(
        client,
        "register",
        {"username": name, "email": f"{name}@example.com", "password": "Long-password-123"},
    )
    assert response.status_code == 201, response.text
    return str(response.json()["access_token"])


def player(client: TestClient, name: str) -> str:
    client.cookies.clear()
    return register(client, name)


def room(client: TestClient) -> tuple[str, str, str]:
    white = register(client, "whiteplayer")
    black = player(client, "blackplayer")
    response = client.post("/api/v1/games", json={"opponent": "blackplayer"}, headers=bearer(white))
    assert response.status_code == 201, response.text
    return response.json()["id"], white, black


def create(client: TestClient, token: str, level: int = 1, *, color: str | None = None) -> str:
    """Create a game against the computer."""
    body: dict[str, object] = {"level": level}
    if color is not None:
        body["color"] = color
    response = client.post("/api/v1/games/computer", headers=bearer(token), json=body)
    assert response.status_code == 201, response.text
    assert set(response.json()) == {"id"}
    return str(UUID(response.json()["id"]))


def queue(
    client: TestClient, token: str, control: str = "3+2", *, method: str = "POST", ticket: str = ""
) -> dict[str, Any]:
    response = client.request(
        method,
        "/api/v1/matchmaking" + (f"/{ticket}" if ticket else ""),
        headers=bearer(token),
        json={"time_control": control} if method == "POST" else None,
    )
    assert response.status_code == 200, response.text
    return dict(response.json())


def ranked_room(client: TestClient, control: str = "3+2") -> tuple[str, str, str]:
    first, second = (player(client, name) for name in ("first_player", "second_player"))
    assert queue(client, first, control)["state"] == "queued"
    match = queue(client, second, control)
    assert match["state"] == "matched"
    return match["game_id"], first, second


def board(client: TestClient, token: str | None = None, **params: Any) -> dict[str, Any]:
    response = client.get(
        "/api/v1/leaderboard", params=params, headers=bearer(token) if token else {}
    )
    assert response.status_code == 200, response.text
    return dict(response.json())


# Player socket


@contextmanager
def connect(client: TestClient, game_id: str, token: str) -> Iterator[WebSocketTestSession]:
    with client.websocket_connect(f"/api/v1/games/{game_id}/ws") as ws:
        ws.send_json({"type": "auth", "token": token})
        yield ws


def move(version: int, uci: str) -> dict[str, Any]:
    return {"type": "move", "version": version, "request_id": str(uuid4()), "uci": uci}


def frame(ws: WebSocketTestSession, kind: str = "state") -> dict[str, Any]:
    message = ws.receive_json()
    assert message["type"] == kind, message
    return dict(message)


def error(ws: WebSocketTestSession, code: str) -> dict[str, Any]:
    message = frame(ws, "error")
    assert message["code"] == code, message
    assert message["message"]
    return frame(ws)


def both(w: WebSocketTestSession, b: WebSocketTestSession) -> tuple[dict[str, Any], ...]:
    return frame(w), frame(b)


def present(ws: WebSocketTestSession, state: dict[str, Any]) -> dict[str, Any]:
    """Skip states sent before the other player's join reached this socket."""
    while not all(state["presence"].values()):
        state = ws.receive_json()
        assert state["type"] == "state", state
    return state


@contextmanager
def pair(
    client: TestClient, game: tuple[str, str, str]
) -> Iterator[tuple[WebSocketTestSession, WebSocketTestSession]]:
    game_id, white, black = game
    with connect(client, game_id, white) as w, connect(client, game_id, black) as b:
        assert present(w, frame(w))["color"] == "w"
        assert present(b, frame(b))["color"] == "b"
        yield w, b


@contextmanager
def sockets(
    client: TestClient, room: tuple[str, str, str], *, ratings: tuple[int, int] = (1200, 1200)
) -> Iterator[tuple[WebSocketTestSession, WebSocketTestSession]]:
    """Both sockets of a rated game, as (white, black)."""
    game_id, first, second = room
    with connect(client, game_id, first) as a, connect(client, game_id, second) as b:
        a_state, b_state = present(a, a.receive_json()), present(b, b.receive_json())
        assert a_state["rated"] and b_state["rated"]
        assert a_state["color"] != b_state["color"]
        assert (a_state["player_rating"], a_state["opponent_rating"]) == ratings
        assert (b_state["player_rating"], b_state["opponent_rating"]) == ratings[::-1]
        yield (a, b) if a_state["color"] == "w" else (b, a)


def moves(
    white: WebSocketTestSession, black: WebSocketTestSession, ucis: list[str]
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    white_state: dict[str, Any] = {}
    black_state: dict[str, Any] = {}
    message: dict[str, Any] = {}
    for version, uci in enumerate(ucis):
        message = move(version, uci)
        (white if version % 2 == 0 else black).send_json(message)
        white_state, black_state = white.receive_json(), black.receive_json()
        assert white_state["version"] == black_state["version"] == version + 1
    return white_state, black_state, message
