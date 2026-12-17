from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.integration.test_matchmaking import bearer, execute, player
from tests.integration.test_rated_games import moves, ranked_room, sockets

PATH = "/api/v1/leaderboard"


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


def board(client: TestClient, token: str | None = None, **params: Any) -> dict[str, Any]:
    response = client.get(PATH, params=params, headers=bearer(token) if token else {})
    assert response.status_code == 200, response.text
    return dict(response.json())


def test_competition_ranking_ties_and_qualification(auth_client: TestClient) -> None:
    seed_player("ada", 1500, wins=4, losses=1)
    seed_player("bob", 1400, wins=2)
    seed_player("cat", 1400, wins=1, draws=1)
    seed_player("dan", 1300)
    seed_player("eve", 1900, wins=0)  # zero rated games: hidden
    seed_player("gone", 2000, active=False)  # deactivated: hidden
    seed_player("rapidonly", 1700, speed="rapid")
    data = board(auth_client)
    assert data["speed"] == "blitz" and data["page"] == 1 and data["page_size"] == 25
    assert data["total"] == 4 and data["has_more"] is False and data["me"] is None
    # Equal ratings share a rank and the next rank skips (1, 2, 2, 4); ties order by user id.
    assert [(row["rank"], row["rating"]) for row in data["items"]] == [
        (1, 1500),
        (2, 1400),
        (2, 1400),
        (4, 1300),
    ]
    assert {row["username"] for row in data["items"][1:3]} == {"bob", "cat"}
    ada = data["items"][0]
    assert ada == {
        "rank": 1,
        "username": "ada",
        "avatar_key": None,
        "rating": 1500,
        "games": 5,
        "wins": 4,
        "losses": 1,
        "draws": 0,
        "provisional": False,
    }
    assert all(row["provisional"] for row in data["items"][1:])
    assert "email" not in str(data)
    rapid = board(auth_client, speed="rapid")
    assert [row["username"] for row in rapid["items"]] == ["rapidonly"]


def test_pagination_boundaries_and_me(auth_client: TestClient) -> None:
    for index in range(25):
        seed_player(f"p{index:02d}", 1600 - index)
    first = board(auth_client)
    assert len(first["items"]) == 25 and first["total"] == 25 and first["has_more"] is False
    assert board(auth_client, page=2) == {**first, "page": 2, "items": [], "has_more": False}
    seed_player("p25", 1000)
    first = board(auth_client)
    assert len(first["items"]) == 25 and first["total"] == 26 and first["has_more"] is True
    second = board(auth_client, page=2)
    assert [row["username"] for row in second["items"]] == ["p25"]
    assert second["items"][0]["rank"] == 26 and second["has_more"] is False

    token = player(auth_client, "viewer")
    # Registered but unrated: not on the board, so no "me".
    assert board(auth_client, token)["me"] is None
    set_rating("viewer", 1000, wins=0, losses=3)
    me = board(auth_client, token)["me"]
    # Ties p25 at 1000 for rank 26; either tie position (26 or 27) is on page 2.
    assert me == {"rank": 26, "page": 2, "rating": 1000, "games": 3, "provisional": True}
    set_rating("viewer", 1599, wins=5)
    assert board(auth_client, token)["me"]["page"] == 1
    # Anonymous and broken tokens are treated the same: no "me", never 401.
    assert board(auth_client)["me"] is None
    assert board(auth_client, "not-a-token")["me"] is None
    execute("UPDATE users SET is_active=false WHERE username='viewer'")
    assert board(auth_client, token)["me"] is None


@pytest.mark.parametrize(
    "params",
    [{"speed": "classical"}, {"speed": ""}, {"page": 0}, {"page": 1001}, {"page": "x"}],
)
def test_invalid_query_is_rejected(auth_client: TestClient, params: dict[str, Any]) -> None:
    assert auth_client.get(PATH, params=params).status_code == 422


def test_page_bounds_accept_the_last_page(auth_client: TestClient) -> None:
    data = board(auth_client, page=1000, speed="bullet")
    assert data["items"] == [] and data["total"] == 0 and data["has_more"] is False


def test_public_reads_are_rate_limited_per_address(auth_client: TestClient) -> None:
    for _ in range(120):
        assert auth_client.get(PATH).status_code == 200
    response = auth_client.get(PATH)
    assert response.status_code == 429 and "retry-after" in response.headers
    # The profile router shares the same public-read budget.
    assert auth_client.get("/api/v1/users/nobody").status_code == 429


def test_real_rated_game_appears_on_the_leaderboard(auth_client: TestClient) -> None:
    room = ranked_room(auth_client)
    _, first, second = room
    with sockets(auth_client, room) as (white, black):
        moves(white, black, ["f2f3", "e7e5", "g2g4", "d8h4"])
    data = board(auth_client, first)
    assert [(row["rank"], row["rating"], row["games"]) for row in data["items"]] == [
        (1, 1216, 1),
        (2, 1184, 1),
    ]
    winner = data["items"][0]["username"]
    mine = data["me"]
    theirs = board(auth_client, second)["me"]
    assert {mine["rank"], theirs["rank"]} == {1, 2}
    assert data["items"][mine["rank"] - 1]["rating"] == mine["rating"]
    assert winner in ("first_player", "second_player")
    assert board(auth_client, speed="rapid")["items"] == []
