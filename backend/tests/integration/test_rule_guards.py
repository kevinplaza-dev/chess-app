"""Rules a one-line change could break without any other test failing."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tests.integration.helpers import (
    bearer,
    board,
    both,
    connect,
    execute,
    frame,
    move,
    moves,
    mutation,
    pair,
    player,
    queue,
    register,
    room,
    seed_player,
    set_rating,
)

# Clocks


def test_a_move_adds_the_increment_and_hands_over_the_clock(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        moves(w, b, ["e2e4", "e7e5"])
        for version, uci, mover, mine, theirs in (
            (2, "g1f3", w, "white_ms", "black_ms"),
            (3, "b8c6", b, "black_ms", "white_ms"),
        ):
            execute(
                "UPDATE games SET white_remaining_ms=60000, black_remaining_ms=60000, "
                "increment_ms=2000, turn_started_at=clock_timestamp()-interval '10 seconds' "
                "WHERE id=:id",
                id=game[0],
            )
            mover.send_json(move(version, uci))
            clock = both(w, b)[0]["clock"]
            # The mover pays about 10 s and gains 2 s; the opponent pays nothing for that time.
            assert 50000 < clock[mine] <= 52000
            assert 58000 < clock[theirs] <= 60000


def test_black_gets_a_full_first_move_window(auth_client: TestClient) -> None:
    game = room(auth_client)
    with pair(auth_client, game) as (w, b):
        execute(
            "UPDATE games SET first_move_deadline=clock_timestamp()+interval '10 seconds' "
            "WHERE id=:id",
            id=game[0],
        )
        w.send_json(move(0, "e2e4"))
        assert both(w, b)[0]["clock"]["first_move_ms"] > 25000
        b.send_json({"type": "resign"})
        state = frame(w)
        assert state["status"] == "aborted"
        assert state["clock"]["first_move_ms"] is None


# Matchmaking


def test_polling_renews_the_search_lease(auth_client: TestClient) -> None:
    alice = player(auth_client, "alice")
    first = queue(auth_client, alice)
    execute(
        "UPDATE matchmaking_tickets SET joined_at=clock_timestamp()-interval '15 seconds', "
        "expires_at=clock_timestamp()+interval '5 seconds'"
    )
    assert queue(auth_client, alice, method="PUT", ticket=first["ticket_id"]) == first
    [(left,)] = execute(
        "SELECT EXTRACT(EPOCH FROM expires_at-clock_timestamp()) FROM matchmaking_tickets"
    )
    assert left > 10


def test_a_long_wait_does_not_widen_the_other_players_range(auth_client: TestClient) -> None:
    alice, bob = (player(auth_client, name) for name in ("alice", "bobby"))
    set_rating("bobby", 1350)
    first = queue(auth_client, alice)
    execute("UPDATE matchmaking_tickets SET joined_at=clock_timestamp()-interval '15 seconds'")
    assert queue(auth_client, bob)["state"] == "queued"
    # Alice's range now reaches Bob, but Bob has only just joined.
    again = queue(auth_client, alice, method="PUT", ticket=first["ticket_id"])
    assert again["state"] == "queued"


# Sessions and limits


def test_refresh_keeps_the_original_expiry(auth_client: TestClient) -> None:
    register(auth_client, "alice")
    execute(
        "UPDATE refresh_sessions "
        "SET expires_at=date_trunc('second', clock_timestamp())+interval '1 day'"
    )
    assert mutation(auth_client, "refresh").status_code == 200
    assert execute("SELECT count(*), count(DISTINCT expires_at) FROM refresh_sessions") == [(2, 1)]


def test_a_rate_limit_window_is_fixed(auth_client: TestClient) -> None:
    alice = player(auth_client, "alice")
    execute("TRUNCATE auth_throttles")
    queue(auth_client, alice)
    execute(
        "UPDATE auth_throttles SET attempts=1000, expires_at=clock_timestamp()+interval '5 seconds'"
    )
    refused = auth_client.get("/api/v1/matchmaking", headers=bearer(alice))
    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) <= 5  # a refused try does not extend it
    execute("UPDATE auth_throttles SET expires_at=clock_timestamp()-interval '1 second'")
    assert auth_client.get("/api/v1/matchmaking", headers=bearer(alice)).status_code == 200
    assert execute("SELECT attempts FROM auth_throttles") == [(1,)]


# Chat and leaderboard


def test_chat_limit_is_per_player(auth_client: TestClient) -> None:
    game_id, _, black = room(auth_client)
    execute(
        "INSERT INTO game_messages(game_id,user_id,request_id,body,created_at) "
        "SELECT id, white_user_id, gen_random_uuid(), 'hi', clock_timestamp() "
        "FROM games, generate_series(1,60)"
    )
    with connect(auth_client, game_id, black) as b:
        frame(b)
        frame(b, "chat")
        b.send_json({"type": "chat", "request_id": str(uuid4()), "text": "still allowed"})
        frame(b)
        assert frame(b, "chat")["messages"][-1]["text"] == "still allowed"


def test_the_last_row_of_a_page_belongs_to_that_page(auth_client: TestClient) -> None:
    viewer = player(auth_client, "viewer")
    set_rating("viewer", 1000)
    for index in range(24):
        seed_player(f"top_{index:02}", 1500)
    page = board(auth_client, viewer)
    assert page["me"]["page"] == 1
    assert page["items"][-1]["username"] == "viewer"
