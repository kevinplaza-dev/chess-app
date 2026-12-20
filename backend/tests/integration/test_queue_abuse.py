"""Phase 14: repeat pairings between two accounts and repeated first-move aborts."""

import time

import pytest
from fastapi.testclient import TestClient

from app.chess import START_FEN
from tests.integration.helpers import (
    bearer,
    both,
    connect,
    execute,
    frame,
    moves,
    player,
    queue,
    ranked_room,
    room,
    sockets,
    user_id,
)

PATH = "/api/v1/matchmaking"


def seed_game(white: str, black: str, *, aborted_by: str | None = None, age: str = "0") -> None:
    """A finished rated game, or with `aborted_by` a queue game that seat aborted."""
    finished = aborted_by is None
    execute(
        "INSERT INTO games (id, kind, status, white_user_id, black_user_id, rated, speed, "
        "initial_time_ms, white_remaining_ms, black_remaining_ms, initial_fen, current_fen, "
        "result, termination, created_at, ended_at, aborted_by) VALUES (gen_random_uuid(), "
        "'multiplayer', :status, :white, :black, :rated, 'blitz', 180000, 180000, 180000, "
        ":fen, :fen, :result, :termination, statement_timestamp() - CAST(:age AS interval), "
        "statement_timestamp() - CAST(:age AS interval), :aborted_by)",
        status="finished" if finished else "aborted",
        white=user_id(white),
        black=user_id(black),
        rated=finished,
        fen=START_FEN,
        result="1-0" if finished else "*",
        termination="resignation" if finished else "aborted",
        age=age,
        aborted_by=aborted_by,
    )


def test_repeat_pair_limit_counts_recent_rated_games_in_either_colour(
    auth_client: TestClient,
) -> None:
    alice, bob, carol = (player(auth_client, name) for name in ("alice", "bobby", "carol"))
    seed_game("alice", "bobby")
    seed_game("bobby", "alice")
    # Aborted queue games and old rated games do not count toward the limit.
    seed_game("alice", "bobby", aborted_by="w")
    seed_game("alice", "bobby", age="24 hours 1 second")
    assert queue(auth_client, alice)["state"] == "queued"
    match = queue(auth_client, bob)
    assert match["state"] == "matched"
    execute(
        "UPDATE games SET status='finished', result='1-0', termination='resignation', "
        "ended_at=clock_timestamp() WHERE id=:id",
        id=match["game_id"],
    )
    # Three rated games today: the queue keeps them apart, but pairs each with someone else.
    first = queue(auth_client, alice)
    assert queue(auth_client, bob)["state"] == "queued"
    assert queue(auth_client, alice, method="PUT", ticket=first["ticket_id"])["state"] == "queued"
    match = queue(auth_client, carol)
    assert match["state"] == "matched"
    assert queue(auth_client, alice, method="GET") == match
    assert queue(auth_client, bob, method="GET")["state"] == "queued"


def test_repeat_pair_window_reopens(auth_client: TestClient) -> None:
    alice, bob = (player(auth_client, name) for name in ("alice", "bobby"))
    for _ in range(3):
        seed_game("alice", "bobby")
    assert queue(auth_client, alice)["state"] == "queued"
    assert queue(auth_client, bob)["state"] == "queued"
    execute("UPDATE games SET created_at=created_at - interval '24 hours'")
    assert queue(auth_client, alice)["state"] == "matched"


def test_private_rooms_stay_unlimited(auth_client: TestClient) -> None:
    # Only queue games are rated, so the limit never blocks an invite between the pair.
    _, white, _ = room(auth_client)
    for _ in range(3):
        seed_game("whiteplayer", "blackplayer")
    response = auth_client.post(
        "/api/v1/games", json={"opponent": "blackplayer"}, headers=bearer(white)
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize(
    ("plies", "resigner", "seat"), [(0, 0, "w"), (0, 1, None), (1, 0, None), (1, 1, "b")]
)
def test_resign_abort_blames_only_the_side_to_move(
    auth_client: TestClient, plies: int, resigner: int, seat: str | None
) -> None:
    # Aborting while the opponent stalls their first move is not the aborter's strike.
    room_ = ranked_room(auth_client)
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4"][:plies])
        (white, black)[resigner].send_json({"type": "resign"})
        assert both(white, black)[0]["status"] == "aborted"
    assert execute("SELECT aborted_by FROM games WHERE id=:id", id=room_[0]) == [(seat,)]


@pytest.mark.parametrize(("plies", "seat"), [(0, "w"), (1, "b")])
def test_first_move_timeout_blames_the_side_to_move(
    auth_client: TestClient, plies: int, seat: str
) -> None:
    room_ = ranked_room(auth_client)
    with sockets(auth_client, room_) as (white, black):
        moves(white, black, ["e2e4"][:plies])
    execute(
        "UPDATE games SET first_move_deadline=clock_timestamp() - interval '1 second' "
        "WHERE id=:id",
        id=room_[0],
    )
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        rows = execute("SELECT status, aborted_by FROM games WHERE id=:id", id=room_[0])
        if rows[0][0] != "active":
            break
        time.sleep(0.05)
    assert rows == [("aborted", seat)]


def test_unrated_first_move_timeout_records_no_seat(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    with connect(auth_client, game_id, white), connect(auth_client, game_id, black):
        pass
    execute(
        "UPDATE games SET first_move_deadline=clock_timestamp() - interval '1 second' "
        "WHERE id=:id",
        id=game_id,
    )
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        rows = execute("SELECT status, aborted_by FROM games WHERE id=:id", id=game_id)
        if rows[0][0] != "active":
            break
        time.sleep(0.05)
    assert rows == [("aborted", None)]


def test_unrated_abort_records_no_seat(auth_client: TestClient) -> None:
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        ws.send_json({"type": "resign"})
        while frame(ws)["status"] != "aborted":
            pass
    assert execute("SELECT status, aborted_by FROM games") == [("aborted", None)]


def test_repeated_aborts_pause_search_until_the_window_passes(auth_client: TestClient) -> None:
    alice = player(auth_client, "alice")
    bob = player(auth_client, "bobby")
    seed_game("alice", "bobby", aborted_by="w", age="14 minutes")
    seed_game("bobby", "alice", aborted_by="b", age="5 minutes")
    # Bob's aborts are his own; the opponent who waited is never blamed.
    seed_game("bobby", "alice", aborted_by="w")
    seed_game("alice", "bobby", aborted_by="b", age="15 minutes 1 second")
    # Two recent aborts: still allowed.
    first = queue(auth_client, alice)
    assert queue(auth_client, alice, method="DELETE", ticket=first["ticket_id"]) == {
        "state": "idle"
    }
    seed_game("alice", "bobby", aborted_by="w", age="1 minute")
    refused = auth_client.post(PATH, headers=bearer(alice), json={"time_control": "3+2"})
    assert refused.status_code == 429
    assert refused.json() == {
        "detail": "You aborted too many rated games before the first move. "
        "Rated search is paused for a few minutes."
    }
    # The third most recent abort leaves the window in about a minute.
    assert 55 <= int(refused.headers["Retry-After"]) <= 60
    assert execute("SELECT count(*) FROM matchmaking_tickets") == [(0,)]
    assert queue(auth_client, alice, method="GET") == {"state": "idle"}
    assert queue(auth_client, bob)["state"] == "queued"
    execute("UPDATE games SET created_at=created_at - interval '1 minute'")
    assert queue(auth_client, alice)["state"] == "matched"
