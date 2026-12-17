import random
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.db.models import START_FEN
from tests.integration.test_leaderboard import board, seed_player, set_rating
from tests.integration.test_matchmaking import bearer, execute, player
from tests.integration.test_rated_games import moves, ranked_room, sockets

PATH = "/api/v1/users"


def user_id(name: str) -> str:
    [(value,)] = execute("SELECT id FROM users WHERE username=:name", name=name)
    return str(value)


def seed_game(
    white: str | None,
    black: str | None,
    result: str = "1-0",
    *,
    minutes_ago: int = 10,
    rated: bool = True,
    speed: str = "blitz",
    status: str = "finished",
    changes: tuple[tuple[int, int], tuple[int, int]] | None = ((1200, 1216), (1200, 1184)),
) -> str:
    """Insert an ended game (and its rating ledger when rated) as of `minutes_ago`."""
    game_id = str(uuid4())
    computer = white is None or black is None
    termination = (
        "aborted"
        if status == "aborted"
        else ("agreement" if result == "1/2-1/2" else "resignation")
    )
    execute(
        "INSERT INTO games (id,kind,status,white_user_id,black_user_id,ai_level,rated,speed,"
        "initial_time_ms,increment_ms,white_remaining_ms,black_remaining_ms,turn_started_at,"
        "result,termination,ended_at,created_at,initial_fen,current_fen) VALUES (:id,:kind,:status,"
        "(SELECT id FROM users WHERE username=:white),(SELECT id FROM users WHERE username=:black),"
        ":ai,:rated,:speed,180000,2000,1000,1000,"
        "now() - make_interval(mins => :ago + 5),:result,:termination,"
        "now() - make_interval(mins => :ago),now() - make_interval(mins => :ago + 5),:fen,:fen)",
        fen=START_FEN,
        id=game_id,
        kind="computer" if computer else "multiplayer",
        status=status,
        white=white,
        black=black,
        ai=2 if computer else None,
        rated=rated,
        speed=speed,
        result="*" if status == "aborted" else result,
        termination=termination,
        ago=minutes_ago,
    )
    if rated and changes and white and black:
        for name, (before, after) in zip((white, black), changes, strict=True):
            execute(
                "INSERT INTO rating_changes(game_id,user_id,speed,rating_before,rating_after,"
                "created_at) VALUES (:game,(SELECT id FROM users WHERE username=:name),:speed,"
                ":before,:after,now() - make_interval(mins => :ago))",
                game=game_id,
                name=name,
                speed=speed,
                before=before,
                after=after,
                ago=minutes_ago,
            )
    return game_id


def get_profile(client: TestClient, name: str, token: str | None = None) -> dict[str, Any]:
    response = client.get(f"{PATH}/{name}", headers=bearer(token) if token else {})
    assert response.status_code == 200, response.text
    return dict(response.json())


def test_new_player_has_three_default_ratings_and_no_email(auth_client: TestClient) -> None:
    token = player(auth_client, "newbie")
    data = get_profile(auth_client, "newbie")
    assert set(data) == {
        "username",
        "avatar_key",
        "created_at",
        "is_me",
        "ratings",
        "recent_games",
    }
    assert data["username"] == "newbie" and data["avatar_key"] is None
    assert data["is_me"] is False and data["recent_games"] == []
    assert data["ratings"] == [
        {
            "speed": speed,
            "rating": 1200,
            "games": 0,
            "wins": 0,
            "losses": 0,
            "draws": 0,
            "peak": 1200,
            "rank": None,
            "provisional": True,
        }
        for speed in ("bullet", "blitz", "rapid")
    ]
    assert "example.com" not in auth_client.get(f"{PATH}/newbie").text
    assert get_profile(auth_client, "newbie", token)["is_me"] is True
    # A broken bearer token is just anonymous on a public page.
    assert get_profile(auth_client, "newbie", "garbage")["is_me"] is False
    history = auth_client.get(f"{PATH}/newbie/rating-history", params={"speed": "rapid"})
    assert history.json() == {"speed": "rapid", "points": []}


@pytest.mark.parametrize("name", ["nobody", "ab", "bad-name", "a" * 25, "inactive", "me"])
def test_unknown_invalid_or_inactive_player_is_404(auth_client: TestClient, name: str) -> None:
    seed_player("inactive", active=False)
    for suffix in ("", "/rating-history"):
        response = auth_client.get(f"{PATH}/{name}{suffix}")
        assert response.status_code == 404
        assert response.json() == {"detail": "Player not found"}


def test_lookup_ignores_case(auth_client: TestClient) -> None:
    player(auth_client, "casey")
    assert get_profile(auth_client, "CaSeY")["username"] == "casey"
    assert auth_client.get(f"{PATH}/CASEY/rating-history").status_code == 200


def test_invalid_speed_is_422(auth_client: TestClient) -> None:
    player(auth_client, "speedy")
    response = auth_client.get(f"{PATH}/speedy/rating-history", params={"speed": "classical"})
    assert response.status_code == 422


def test_stats_peak_rank_and_private_games_excluded(auth_client: TestClient) -> None:
    for name in ("ada", "grace", "linus"):
        seed_player(name, 1200, wins=0)
    set_rating("ada", 1210, wins=2, losses=1)
    set_rating("grace", 1250, wins=1)
    set_rating("linus", 1210, wins=1)
    execute("UPDATE users SET avatar_key='0123abcd0123abcd' WHERE username='grace'")
    oldest = seed_game("ada", "grace", "1-0", minutes_ago=50, changes=((1200, 1216), (1200, 1184)))
    peak = seed_game("linus", "ada", "0-1", minutes_ago=40, changes=((1200, 1184), (1216, 1240)))
    latest = seed_game("grace", "ada", "1-0", minutes_ago=30, changes=((1184, 1214), (1240, 1210)))
    # Private or unrated games never reach the public list.
    seed_game("ada", "linus", "1/2-1/2", minutes_ago=1, rated=False)
    seed_game("ada", None, "1-0", minutes_ago=2, rated=False)
    seed_game("ada", "linus", status="aborted", minutes_ago=3, rated=False)

    data = get_profile(auth_client, "ada")
    blitz = data["ratings"][1]
    assert blitz == {
        "speed": "blitz",
        "rating": 1210,
        "games": 3,
        "wins": 2,
        "losses": 1,
        "draws": 0,
        "peak": 1240,
        # grace at 1250 is the only player above; linus ties ada at 1210.
        "rank": 2,
        "provisional": True,
    }
    assert get_profile(auth_client, "linus")["ratings"][1]["rank"] == 2
    assert [game["id"] for game in data["recent_games"]] == [latest, peak, oldest]
    first = data["recent_games"][0]
    assert first == {
        "id": latest,
        "speed": "blitz",
        "time_control": "3+2",
        "color": "black",
        "opponent": "grace",
        "opponent_avatar_key": "0123abcd0123abcd",
        "opponent_active": True,
        "result": "1-0",
        "outcome": "loss",
        "termination": "resignation",
        "rating_before": 1240,
        "rating_after": 1210,
        "ended_at": first["ended_at"],
        "viewer_can_replay": False,
    }
    assert [game["outcome"] for game in data["recent_games"]] == ["loss", "win", "win"]
    assert [game["color"] for game in data["recent_games"]] == ["black", "black", "white"]
    # Inactive opponents' games stay in the record, flagged so the UI does not link a 404.
    execute("UPDATE users SET is_active=false WHERE username='linus'")
    games = get_profile(auth_client, "ada")["recent_games"]
    assert [(game["opponent"], game["opponent_active"]) for game in games] == [
        ("grace", True),
        ("linus", False),
        ("grace", True),
    ]
    # ...but they no longer count towards rank, even when rated higher.
    set_rating("linus", 1300, wins=1)
    assert get_profile(auth_client, "ada")["ratings"][1]["rank"] == 2

    points = auth_client.get(f"{PATH}/ada/rating-history").json()
    assert points["speed"] == "blitz"
    assert [(p["rating"], p["game_id"]) for p in points["points"]] == [
        (1216, oldest),
        (1240, peak),
        (1210, latest),
    ]
    assert auth_client.get(f"{PATH}/ada/rating-history?speed=rapid").json()["points"] == []


def test_recent_games_are_capped_and_history_keeps_latest(auth_client: TestClient) -> None:
    seed_player("ada", 1200)
    seed_player("bob", 1200)
    ids = [seed_game("ada", "bob", minutes_ago=100 - index) for index in range(12)]
    games = get_profile(auth_client, "ada")["recent_games"]
    assert [game["id"] for game in games] == ids[::-1][:10]
    # Insert enough ledger rows to exceed the 200-point window.
    execute(
        "INSERT INTO games (id,kind,status,white_user_id,black_user_id,rated,speed,"
        "initial_time_ms,increment_ms,white_remaining_ms,black_remaining_ms,result,termination,"
        "ended_at,created_at,initial_fen,current_fen) "
        "SELECT gen_random_uuid(),'multiplayer','finished',a.id,b.id,true,'bullet',60000,0,1,1,"
        "'1-0','resignation',now(),now() - interval '1 day',:fen,:fen "
        "FROM users a, users b, generate_series(1, 205) "
        "WHERE a.username='ada' AND b.username='bob'",
        fen=START_FEN,
    )
    execute(
        "INSERT INTO rating_changes(game_id,user_id,speed,rating_before,rating_after,created_at) "
        "SELECT g.id, g.white_user_id, 'bullet', 1200, "
        "1000 + row_number() OVER (ORDER BY g.id), "
        "now() - interval '1 day' + row_number() OVER (ORDER BY g.id) * interval '1 second' "
        "FROM games g WHERE g.speed = 'bullet'"
    )
    points = auth_client.get(f"{PATH}/ada/rating-history?speed=bullet").json()["points"]
    assert len(points) == 200
    assert [p["rating"] for p in points] == list(range(1006, 1206))


def test_viewer_can_replay_only_own_games(auth_client: TestClient) -> None:
    ada = player(auth_client, "ada")
    bob = player(auth_client, "bob")
    carol = player(auth_client, "carol")
    for name in ("ada", "bob"):
        set_rating(name, 1200, wins=1)
    seed_game("ada", "bob")
    assert get_profile(auth_client, "ada")["recent_games"][0]["viewer_can_replay"] is False
    assert get_profile(auth_client, "ada", carol)["recent_games"][0]["viewer_can_replay"] is False
    for token in (ada, bob):
        games = get_profile(auth_client, "ada", token)["recent_games"]
        assert games[0]["viewer_can_replay"] is True
    # A revoked session falls back to anonymous rather than 401.
    execute("UPDATE refresh_sessions SET revoked_at=now()")
    games = get_profile(auth_client, "ada", ada)
    assert games["is_me"] is False and games["recent_games"][0]["viewer_can_replay"] is False


def test_real_rated_game_appears_on_both_profiles(auth_client: TestClient) -> None:
    room = ranked_room(auth_client)
    game_id, first, second = room
    with sockets(auth_client, room) as (white, black):
        moves(white, black, ["f2f3", "e7e5", "g2g4", "d8h4"])
    profiles = {
        name: get_profile(auth_client, name, first) for name in ("first_player", "second_player")
    }
    rows = {name: data["recent_games"][0] for name, data in profiles.items()}
    assert {row["outcome"] for row in rows.values()} == {"win", "loss"}
    for name, row in rows.items():
        assert row["id"] == game_id and row["time_control"] == "3+2"
        assert row["termination"] == "checkmate" and row["result"] == "0-1"
        assert row["viewer_can_replay"] is True
        assert row["opponent"] == ({"first_player", "second_player"} - {name}).pop()
        blitz = profiles[name]["ratings"][1]
        assert blitz["games"] == 1 and blitz["rating"] == row["rating_after"]
        assert blitz["rank"] == (1 if row["outcome"] == "win" else 2)
        # Peak is max(current, best rating_after), so a first-game loss peaks at 1184.
        assert blitz["peak"] == row["rating_after"]
        history = auth_client.get(f"{PATH}/{name}/rating-history").json()["points"]
        assert [(p["rating"], p["game_id"]) for p in history] == [(row["rating_after"], game_id)]
    assert profiles["first_player"]["is_me"] is True
    assert profiles["second_player"]["is_me"] is False
    # A stranger sees the game listed but cannot replay it.
    stranger = player(auth_client, "stranger")
    row = get_profile(auth_client, "first_player", stranger)["recent_games"][0]
    assert row["viewer_can_replay"] is False
    assert second  # both players took part


def test_outcomes_from_both_sides(auth_client: TestClient) -> None:
    seed_player("ada", 1200)
    seed_player("bob", 1200)
    white_loss = seed_game("ada", "bob", "0-1", minutes_ago=30)
    white_draw = seed_game("ada", "bob", "1/2-1/2", minutes_ago=20)
    black_draw = seed_game("bob", "ada", "1/2-1/2", minutes_ago=10)
    expected = {
        "ada": [
            (black_draw, "black", "draw"),
            (white_draw, "white", "draw"),
            (white_loss, "white", "loss"),
        ],
        "bob": [
            (black_draw, "white", "draw"),
            (white_draw, "black", "draw"),
            (white_loss, "black", "win"),
        ],
    }
    for name, rows in expected.items():
        games = get_profile(auth_client, name)["recent_games"]
        assert [(g["id"], g["color"], g["outcome"]) for g in games] == rows
        assert {g["opponent"] for g in games} == {"ada", "bob"} - {name}


def test_peak_is_current_rating_when_above_every_ledger_entry(auth_client: TestClient) -> None:
    seed_player("ada", 1300, wins=2)
    seed_player("bob", 1200)
    seed_game("ada", "bob", changes=((1200, 1216), (1200, 1184)))
    assert get_profile(auth_client, "ada")["ratings"][1]["peak"] == 1300


def test_profile_rank_matches_leaderboard_rank(auth_client: TestClient) -> None:
    rng = random.Random(12)
    for index in range(40):
        games = rng.choice([0, 1, 3, 6])  # zero-game rows must not count
        seed_player(f"r{index:02d}", rng.choice([1150, 1200, 1200, 1250, 1300]), wins=games)
    seed_player("ghost", 5000, active=False)
    rows = board(auth_client)["items"] + board(auth_client, page=2)["items"]
    assert rows and all(row["username"] != "ghost" for row in rows)
    for row in rows:
        blitz = get_profile(auth_client, row["username"])["ratings"][1]
        assert (blitz["rank"], blitz["provisional"]) == (row["rank"], row["provisional"])
