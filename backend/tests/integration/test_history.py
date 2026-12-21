import json
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.chess.pgn import parse_pgn
from tests.integration.helpers import (
    HISTORY,
    bearer,
    create,
    execute,
    history,
    moves,
    player,
    queue,
    ranked_room,
    room,
    sockets,
)

PGN = '[White "Outside White"] [Black "Outside Black"]\n1. f3 e5 2. g4 Qh4 0-1'


def test_import_is_private_persistent_unrated_and_replayable(auth_client: TestClient) -> None:
    alice, bob = (player(auth_client, name) for name in ("alice", "bobby"))
    response = auth_client.post(f"{HISTORY}/import", headers=bearer(alice), json={"pgn": PGN})
    assert response.status_code == 201, response.text
    data = response.json()
    game_id = data["id"]
    assert data["moves"][-1]["san"] == "Qh4#"
    assert auth_client.get(f"{HISTORY}/import/{game_id}", headers=bearer(alice)).json() == data
    listing = history(auth_client, alice)
    assert listing["page"] == 1 and not listing["has_more"]
    assert listing["items"][0]["white"] == "Outside White"
    assert listing["items"][0]["rated"] is False
    assert listing["items"][0]["rating_after"] is None
    assert listing["items"][0]["final_fen"] is None
    assert history(auth_client, bob)["items"] == []
    for suffix in ("", "/pgn"):
        assert (
            auth_client.get(f"{HISTORY}/import/{game_id}{suffix}", headers=bearer(bob)).status_code
            == 404
        )
    assert execute("SELECT count(*) FROM games") == [(0,)]
    assert execute("SELECT count(*) FROM rating_changes") == [(0,)]
    assert execute("SELECT DISTINCT rating,wins,losses,draws FROM user_ratings") == [
        (1200, 0, 0, 0)
    ]
    export = auth_client.get(f"{HISTORY}/import/{game_id}/pgn", headers=bearer(alice))
    assert export.status_code == 200
    assert export.headers["content-type"].startswith("application/x-chess-pgn")
    assert export.headers["cache-control"] == "no-store"
    assert ".pgn" in export.headers["content-disposition"]
    assert parse_pgn(export.text).moves[-1].san == "Qh4#"


@pytest.mark.parametrize("auth_client", ["America/New_York"], indirect=True)
def test_rated_history_exports_actual_result_positions_and_historical_elo(
    auth_client: TestClient,
) -> None:
    game = ranked_room(auth_client)
    game_id, first, second = game
    execute("UPDATE games SET created_at='2026-11-02T00:30:00Z' WHERE id=:id", id=game_id)
    stranger = player(auth_client, "stranger")
    # Live rooms cannot be read through the archive as a spectator shortcut.
    assert auth_client.get(f"{HISTORY}/online/{game_id}", headers=bearer(first)).status_code == 404
    assert history(auth_client, first)["items"] == []
    with sockets(auth_client, game) as (white, black):
        final, _, _ = moves(white, black, ["f2f3", "e7e5", "g2g4", "d8h4"])
    # Keep the archive independent from players' subsequent rating changes.
    execute("UPDATE user_ratings SET rating=rating+100")
    for token in (first, second):
        item = history(auth_client, token)["items"][0]
        assert item["rated"] and item["time_control"] == "3+2"
        assert item["rating_before"] == 1200
        assert item["rating_after"] in (1184, 1216)
        assert item["final_fen"] == final["position"]["fen"]
        detail = auth_client.get(f"{HISTORY}/online/{game_id}", headers=bearer(token)).json()
        assert detail["result"] == "0-1" and detail["termination"] == "checkmate"
        assert detail["moves"][-1]["fen_after"] == final["position"]["fen"]
        assert detail["headers"]["WhiteElo"] == detail["headers"]["BlackElo"] == "1200"
        assert detail["headers"]["Date"] == "2026.11.02"
        imported = parse_pgn(detail["pgn"])
        assert [move.uci for move in imported.moves] == ["f2f3", "e7e5", "g2g4", "d8h4"]
        assert imported.result == "0-1"
    for suffix in ("", "/pgn"):
        assert (
            auth_client.get(
                f"{HISTORY}/online/{game_id}{suffix}", headers=bearer(stranger)
            ).status_code
            == 404
        )
    imported = auth_client.post(
        f"{HISTORY}/import", headers=bearer(first), json={"pgn": detail["pgn"]}
    )
    assert imported.status_code == 201
    combined = history(auth_client, first)["items"]
    assert [item["source"] for item in combined] == ["import", "online"]


@pytest.mark.parametrize("legacy_untimed", [False, True])
def test_aborted_games_remain_unrated_in_history_and_pgn(
    auth_client: TestClient,
    legacy_untimed: bool,
) -> None:
    game_id, first, _ = ranked_room(auth_client)
    execute(
        "UPDATE games SET status='aborted',rated=false,termination='aborted',"
        "ended_at=clock_timestamp(),first_move_deadline=NULL WHERE id=:id",
        id=game_id,
    )
    if legacy_untimed:
        execute("UPDATE games SET turn_started_at=NULL WHERE id=:id", id=game_id)
    item = history(auth_client, first)["items"][0]
    assert item["status"] == "aborted" and item["rated"] is False
    assert item["rating_before"] is item["rating_after"] is None
    detail = auth_client.get(f"{HISTORY}/online/{game_id}", headers=bearer(first)).json()
    assert detail["headers"]["Termination"] == "abandoned"
    assert parse_pgn(detail["pgn"]).moves == ()
    assert detail["result"] == "*"
    assert item["time_control"] == (None if legacy_untimed else "3+2")
    assert detail["headers"]["TimeControl"] == ("-" if legacy_untimed else "180+2")


def test_history_pagination_filters_and_deterministic_ties(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    # Seed validated imports, avoiding API rate-limit bypasses in the application.
    for _ in range(23):
        execute(
            "INSERT INTO imported_games(id,owner_id,headers,initial_fen,moves,result,"
            "ply_count,pgn,created_at) "
            "SELECT :id,id,'{}',:fen,'[]','*',0,:pgn,'2026-11-01T10:00:00Z' "
            "FROM users WHERE username='collector'",
            id=uuid4(),
            fen=parse_pgn("*").initial_fen,
            pgn=parse_pgn("*").export(),
        )
    one = history(auth_client, token)
    two = history(auth_client, token, page=2)
    assert len(one["items"]) == 20 and one["has_more"]
    assert len(two["items"]) == 3 and not two["has_more"]
    assert not ({item["id"] for item in one["items"]} & {item["id"] for item in two["items"]})
    assert history(auth_client, token) == one
    assert history(auth_client, token, source="online")["items"] == []
    assert len(history(auth_client, token, source="import")["items"]) == 20
    for query in ("?page=0", "?page=501", "?source=other"):
        assert auth_client.get(HISTORY + query, headers=bearer(token)).status_code == 422


def test_import_limits_validation_and_no_partial_writes(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    for pgn in ("1. e4 e5 2. e4 *", "a" * 65537, "\ud800", "{" + "é" * 32768 + "} *"):
        result = auth_client.post(
            f"{HISTORY}/import",
            headers={**bearer(token), "Content-Type": "application/json"},
            content=json.dumps({"pgn": pgn}),
        )
        assert result.status_code == 422, result.text
    assert execute("SELECT count(*) FROM imported_games") == [(0,)]
    assert (
        auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "*"}).status_code
        == 201
    )
    assert execute("SELECT count(*) FROM imported_games") == [(1,)]


def test_import_rate_limit_is_shared_and_bounded(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    for _ in range(5):
        response = auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "*"})
        assert response.status_code == 201
    limited = auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "*"})
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) > 0
    assert execute("SELECT count(*) FROM imported_games") == [(5,)]


def test_import_daily_limit_bounds_storage_per_player(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    # A rejected import is not stored, so it does not spend the daily budget.
    invalid = auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "1. e5 *"})
    assert invalid.status_code == 422
    for count in range(1, 51):
        response = auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "*"})
        assert response.status_code == 201, count
        # Expire the per-minute windows only; a day-long window survives.
        execute(
            "UPDATE auth_throttles SET expires_at=clock_timestamp() "
            "WHERE expires_at < clock_timestamp() + interval '1 hour'"
        )
    limited = auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": "*"})
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) > 3600
    assert execute("SELECT count(*) FROM imported_games") == [(50,)]
    # The refused charge rolled back with its import.
    day = "SELECT attempts FROM auth_throttles WHERE expires_at > clock_timestamp() + interval '1h'"
    assert execute(day) == [(50,)]


def active(client: TestClient, token: str) -> list[dict[str, Any]]:
    response = client.get(f"{HISTORY}/active", headers=bearer(token))
    assert response.status_code == 200, response.text
    assert set(response.json()) == {"games"}
    return list(response.json()["games"])


def test_active_games_lists_every_unfinished_game_of_the_viewer(auth_client: TestClient) -> None:
    private, white, black = room(auth_client)
    assert active(auth_client, player(auth_client, "stranger")) == []
    # Rated first although it is the oldest, then newest first.
    queue(auth_client, white)
    rated = queue(auth_client, black)["game_id"]
    execute("UPDATE games SET created_at=created_at-interval '1 day' WHERE id=:id", id=rated)
    computer = create(auth_client, white, color="b")
    games = active(auth_client, white)
    assert [game["id"] for game in games] == [rated, computer, private]
    assert games[0]["rated"] and games[0]["time_control"] == "3+2"
    assert games[1] == {
        "id": computer,
        "white": "Computer",
        "black": "whiteplayer",
        "color": "b",
        "rated": False,
        "time_control": None,
        "fen": parse_pgn("*").initial_fen,
    }
    assert games[2] == {
        "id": private,
        "white": "whiteplayer",
        "black": "blackplayer",
        "color": "w",
        "rated": False,
        "time_control": "10+0",
        "fen": parse_pgn("*").initial_fen,
    }
    assert [(game["id"], game["color"]) for game in active(auth_client, black)][1:] == [
        (private, "b")
    ]
    execute(
        "UPDATE games SET status='aborted',termination='aborted',ended_at=clock_timestamp(),"
        "first_move_deadline=NULL WHERE id=:id",
        id=private,
    )
    assert [game["id"] for game in active(auth_client, black)] == [rated]


def test_active_games_are_capped_at_ten(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    oldest = create(auth_client, token)
    for _ in range(9):
        create(auth_client, token)
    execute("UPDATE auth_throttles SET attempts=1")
    create(auth_client, token)
    games = active(auth_client, token)
    assert len(games) == 10 and oldest not in {game["id"] for game in games}


def test_auth_required_and_revoked_sessions_cannot_read_history(auth_client: TestClient) -> None:
    assert auth_client.get(HISTORY).status_code == 401
    assert auth_client.get(f"{HISTORY}/active").status_code == 401
    assert auth_client.post(f"{HISTORY}/import", json={"pgn": "*"}).status_code == 401
    token = player(auth_client, "collector")
    execute("UPDATE refresh_sessions SET revoked_at=clock_timestamp()")
    assert auth_client.get(HISTORY, headers=bearer(token)).status_code == 401


def test_import_body_limit_is_scoped_and_unknown_ids_do_not_leak(auth_client: TestClient) -> None:
    token = player(auth_client, "collector")
    # More than auth's 16 KiB is permitted for a PGN comment.
    pgn = "{" + "a" * 20000 + "} 1. e4 *"
    assert (
        auth_client.post(f"{HISTORY}/import", headers=bearer(token), json={"pgn": pgn}).status_code
        == 201
    )
    assert (
        auth_client.post(
            f"{HISTORY}/import", headers=bearer(token), content="a" * 524289
        ).status_code
        == 413
    )
    assert auth_client.post("/api/v1/auth/login", content="a" * 20000).status_code == 413
    assert auth_client.get(f"{HISTORY}/import/{uuid4()}", headers=bearer(token)).status_code == 404
    assert auth_client.get(f"{HISTORY}/bogus/{uuid4()}", headers=bearer(token)).status_code == 422
    assert auth_client.get(f"{HISTORY}/online/not-a-uuid", headers=bearer(token)).status_code == 422
