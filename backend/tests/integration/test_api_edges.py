"""HTTP edge cases: room creation, tickets, login, matchmaking and the 503 handler."""

from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.services import profiles
from tests.integration.helpers import bearer, execute, mutation, player, queue, register, room

GAMES = "/api/v1/games"
MATCHMAKING = "/api/v1/matchmaking"
HISTORY = "/api/v1/history"


def test_room_needs_another_active_registered_player(auth_client: TestClient) -> None:
    player(auth_client, "retired")
    execute("UPDATE users SET is_active=false WHERE username='retired'")
    token = player(auth_client, "host_player")
    for opponent in ("host_player", "nobody_here", "retired"):
        response = auth_client.post(GAMES, json={"opponent": opponent}, headers=bearer(token))
        assert response.status_code == 422, opponent
        assert response.json() == {"detail": "Choose another registered player"}
    for body in (
        {"opponent": "Host_Player"},
        {"opponent": "ab"},
        {"opponent": "host_player", "rated": True},
        {"opponent": "retired", "time_control": "7+0"},
        {},
    ):
        response = auth_client.post(GAMES, json=body, headers=bearer(token))
        assert response.status_code == 422, body
        # Validation errors never echo the submitted value.
        assert all(set(item) == {"loc", "msg", "type"} for item in response.json()["detail"])
    assert auth_client.post(GAMES, json={"opponent": "retired"}).status_code == 401
    assert execute("SELECT count(*) FROM games") == [(0,)]


def test_ticket_is_only_for_players_of_an_existing_game(auth_client: TestClient) -> None:
    token = player(auth_client, "ticketed")
    response = auth_client.get(f"{GAMES}/{uuid4()}/ticket", headers=bearer(token))
    assert response.status_code == 404
    assert auth_client.get(f"{GAMES}/not-a-uuid/ticket", headers=bearer(token)).status_code == 422
    assert auth_client.get(f"{GAMES}/{uuid4()}/ticket").status_code == 401


def test_a_deactivated_account_cannot_sign_in_with_the_right_password(
    auth_client: TestClient,
) -> None:
    register(auth_client, "sleeper")
    assert mutation(auth_client, "logout").status_code == 200
    execute("UPDATE users SET is_active=false WHERE username='sleeper'")
    login = {"email": "sleeper@example.com", "password": "Long-password-123"}
    response = mutation(auth_client, "login", login)
    wrong = mutation(auth_client, "login", login | {"password": "Wrong-password-123"})
    assert response.status_code == wrong.status_code == 401
    # Indistinguishable from a wrong password.
    assert response.json() == wrong.json() == {"detail": "Incorrect email or password."}
    execute("UPDATE users SET is_active=true WHERE username='sleeper'")
    assert mutation(auth_client, "login", login).status_code == 200


def test_database_failures_become_a_generic_503(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def broken(*args: object, **kwargs: object) -> None:
        raise OperationalError("SELECT secret_column", {}, Exception("password=hunter2"))

    monkeypatch.setattr(profiles, "leaderboard", broken)
    response = auth_client.get("/api/v1/leaderboard")
    assert response.status_code == 503
    assert response.json() == {"detail": "Service temporarily unavailable"}
    # Only the exception class is logged: no SQL, no driver message.
    assert "OperationalError" in caplog.text
    assert "secret_column" not in caplog.text and "hunter2" not in caplog.text


def test_search_after_signing_in_again_replaces_the_stale_ticket(auth_client: TestClient) -> None:
    token = player(auth_client, "returner")
    first = queue(auth_client, token)
    # Logging out leaves the row but makes it ineligible; a new session must start over.
    assert mutation(auth_client, "logout").status_code == 200
    login = {"email": "returner@example.com", "password": "Long-password-123"}
    response = mutation(auth_client, "login", login)
    assert response.status_code == 200
    token = response.json()["access_token"]
    assert queue(auth_client, token, method="GET") == {"state": "idle"}
    assert execute("SELECT count(*) FROM matchmaking_tickets") == [(1,)]
    second = queue(auth_client, token, "5+0")
    assert second["state"] == "queued" and second["time_control"] == "5+0"
    assert second["ticket_id"] != first["ticket_id"]
    # The old ticket id cannot cancel or renew the new search.
    assert queue(auth_client, token, method="DELETE", ticket=first["ticket_id"]) == second
    assert queue(auth_client, token, method="PUT", ticket=first["ticket_id"]) == second
    opponent = player(auth_client, "opponent")
    match = queue(auth_client, opponent, "5+0")
    assert match["state"] == "matched"
    assert queue(auth_client, token, method="GET") == match
    assert execute("SELECT count(*) FROM matchmaking_tickets") == [(0,)]


def test_matchmaking_rate_limit_is_per_user(auth_client: TestClient) -> None:
    token = player(auth_client, "poller")
    for _ in range(90):
        assert auth_client.get(MATCHMAKING, headers=bearer(token)).status_code == 200
    limited = auth_client.get(MATCHMAKING, headers=bearer(token))
    assert limited.status_code == 429
    assert 0 < int(limited.headers["retry-after"]) <= 60
    assert (
        auth_client.post(
            MATCHMAKING, json={"time_control": "3+2"}, headers=bearer(token)
        ).status_code
        == 429
    )
    assert execute("SELECT count(*) FROM matchmaking_tickets") == [(0,)]
    other = player(auth_client, "patient")
    assert queue(auth_client, other, method="GET") == {"state": "idle"}


def test_an_unrated_room_does_not_block_matchmaking(auth_client: TestClient) -> None:
    host = player(auth_client, "host_player")
    guest = player(auth_client, "guest_player")
    response = auth_client.post(GAMES, json={"opponent": "host_player"}, headers=bearer(guest))
    assert response.status_code == 201
    assert queue(auth_client, host)["state"] == "queued"
    match = queue(auth_client, guest)
    assert match["state"] == "matched" and match["game_id"] != response.json()["id"]


def test_history_hides_live_games_and_never_mixes_sources(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    outsider = player(auth_client, "outsider")
    imported = auth_client.post(f"{HISTORY}/import", headers=bearer(white), json={"pgn": "*"})
    assert imported.status_code == 201
    import_id = imported.json()["id"]

    def status(token: str, source: str, target: str) -> int:
        return auth_client.get(f"{HISTORY}/{source}/{target}", headers=bearer(token)).status_code

    # A live game is not history yet, even for its own players.
    assert [item["source"] for item in history(auth_client, white)["items"]] == ["import"]
    assert status(white, "online", game_id) == status(black, "online", game_id) == 404
    execute(
        "UPDATE games SET status='aborted', termination='aborted', "
        "ended_at=clock_timestamp() WHERE id=:id",
        id=game_id,
    )
    assert status(white, "online", game_id) == status(black, "online", game_id) == 200
    assert status(outsider, "online", game_id) == 404
    # An id is only found under its own source.
    assert status(white, "import", game_id) == status(white, "online", import_id) == 404
    for params in ({"page": 0}, {"page": 501}, {"source": "rated"}):
        response = auth_client.get(HISTORY, params=params, headers=bearer(white))
        assert response.status_code == 422, params
    assert history(auth_client, white, source="online")["items"][0]["id"] == game_id
    assert history(auth_client, black, source="import")["items"] == []
    assert history(auth_client, outsider)["items"] == []


def history(client: TestClient, token: str, **params: str) -> dict[str, Any]:
    response = client.get(HISTORY, params=params, headers=bearer(token))
    assert response.status_code == 200, response.text
    return dict(response.json())
