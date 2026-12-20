"""Phase 14: repeated first-move aborts."""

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
    """A queue game that `aborted_by` aborted."""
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


@pytest.mark.parametrize(("plies", "resigner", "seat"), [(0, 0, "w"), (0, 1, "b"), (1, 0, "w")])
def test_resign_abort_records_the_aborting_seat(
    auth_client: TestClient, plies: int, resigner: int, seat: str
) -> None:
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
