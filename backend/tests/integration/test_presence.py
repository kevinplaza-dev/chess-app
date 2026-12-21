"""Player presence and the rated disconnect forfeit. Time is moved with direct UPDATEs."""

import asyncio
import time
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app import main
from app.db.models import Game
from app.db.session import Database
from app.services import clocks, presence
from app.services.clocks import sweep_once
from tests.integration.helpers import (
    bearer,
    cancel,
    connect,
    create,
    execute,
    frame,
    game_row,
    player,
    ranked_room,
    rating_rows,
    register,
    room,
)

AGO = "clock_timestamp() - make_interval(secs => :seconds)"


@pytest.fixture(autouse=True)
def only_explicit_sweeps(monkeypatch: pytest.MonkeyPatch) -> None:
    """Replace the app's 0.5 s clock worker before auth_client starts it: these tests set
    up games that are already due, so a background sweep could settle one mid-setup."""

    async def idle(*_: object) -> None:
        return None

    monkeypatch.setattr(main, "clock_worker", idle)


def started(client: TestClient, seconds: float) -> None:
    """Pretend this process's clock worker started `seconds` ago (database time)."""
    [(value,)] = execute(f"SELECT {AGO}", seconds=seconds)
    client.app.state.database.clock_started_at = value  # type: ignore[attr-defined]


def sweep(client: TestClient) -> None:
    assert client.portal is not None
    client.portal.call(sweep_once, client.app.state.database)  # type: ignore[attr-defined]


def seats(game_id: str, tokens: dict[str, str]) -> tuple[str, str]:
    [(white, black)] = execute(
        "SELECT w.username, b.username FROM games g JOIN users w ON w.id=g.white_user_id "
        "JOIN users b ON b.id=g.black_user_id WHERE g.id=:id",
        id=game_id,
    )
    return tokens[white], tokens[black]


def rated_game(client: TestClient) -> tuple[str, str, str]:
    """A rated 3+2 game past the first-move phase, White to move with full clocks."""
    game_id, first, second = ranked_room(client)
    white, black = seats(game_id, {"first_player": first, "second_player": second})
    execute(
        "UPDATE games SET first_move_deadline=NULL, turn_started_at=clock_timestamp() WHERE id=:id",
        id=game_id,
    )
    return game_id, white, black


def rows(game_id: str, color: str) -> int:
    [(count,)] = execute(
        "SELECT count(*) FROM game_presence p JOIN games g ON g.id=p.game_id "
        f"WHERE g.id=:id AND p.user_id=g.{color}_user_id",
        id=game_id,
    )
    return int(count)


def gone(game_id: str, color: str, seconds: float) -> None:
    execute(f"UPDATE games SET {color}_gone_at={AGO} WHERE id=:id", id=game_id, seconds=seconds)


def stale(game_id: str, seconds: float) -> None:
    execute(
        f"UPDATE game_presence p SET last_seen={AGO} FROM games g "
        "WHERE g.id=:id AND p.game_id=g.id AND p.user_id=g.black_user_id",
        id=game_id,
        seconds=seconds,
    )


def state(client: TestClient, game_id: str, token: str) -> dict[str, Any]:
    """A fresh state frame from a short-lived extra tab."""
    with connect(client, game_id, token) as ws:
        return frame(ws)


def seen(ws: Any, **presence: bool) -> dict[str, Any]:
    """The next state showing this presence; a join or leave may add states before it."""
    for _ in range(10):
        state = frame(ws)
        if state["presence"] == presence:
            return state
    raise AssertionError(f"no state with presence {presence}")


def test_two_tabs_close_and_reconnect(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        with connect(auth_client, game_id, black) as b1:
            first = frame(b1)
            assert first["presence"] == {"white": True, "black": True}
            assert first["forfeit"] is None
            with connect(auth_client, game_id, black) as b2:
                frame(b2)
                assert rows(game_id, "black") == 2
            # One tab closed: still present, nothing changed for White.
            assert rows(game_id, "black") == 1
            # One bump each for White and Black coming online; the second tab adds none.
            assert game_row(game_id, "black_gone_at, activity_version") == (None, 2)
        assert rows(game_id, "black") == 0
        black_gone_at, activity = game_row(game_id, "black_gone_at, activity_version")
        assert black_gone_at is not None and activity == 3
        left = seen(w, white=True, black=False)
        assert left["presence"] == {"white": True, "black": False}
        assert left["forfeit"]["color"] == "b"
        assert 55000 < left["forfeit"]["ms"] <= 60000
        assert left["version"] == 0 and left["status"] == "active"
        with connect(auth_client, game_id, black) as b3:
            back = frame(b3)
            assert back["presence"] == {"white": True, "black": True}
            assert back["forfeit"] is None
            assert game_row(game_id, "black_gone_at, activity_version") == (None, 4)
            assert frame(w)["presence"]["black"] is True


def test_forfeit_after_grace_settles_once(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        with connect(auth_client, game_id, black) as b:
            frame(b)
        seen(w, white=True, black=False)
        gone(game_id, "black", 58)
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        gone(game_id, "black", 61)
        sweep(auth_client)
        sweep(auth_client)
        final = frame(w)
        assert (final["status"], final["result"], final["termination"]) == (
            "finished",
            "1-0",
            "abandoned",
        )
        assert final["forfeit"] is None and final["rating_change"] is not None
    assert execute("SELECT count(*) FROM rating_changes WHERE game_id=:id", id=game_id) == [(2,)]
    assert rating_rows() == [(1184, 0, 1, 0), (1216, 1, 0, 0)]
    detail = auth_client.get(f"/api/v1/history/online/{game_id}", headers=bearer(white)).json()
    assert detail["termination"] == "abandoned"
    assert detail["headers"]["Termination"] == "abandoned"
    assert detail["pgn"].rstrip().endswith("1-0")


def test_forfeit_is_a_draw_when_the_opponent_cannot_mate(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    execute(
        "UPDATE games SET current_fen='3qk3/8/8/8/8/8/8/4K3 w - - 0 1' WHERE id=:id", id=game_id
    )
    with connect(auth_client, game_id, white) as w:
        frame(w)
        gone(game_id, "black", 120)
        sweep(auth_client)
        assert game_row(game_id, "status, result, termination") == (
            "finished",
            "1/2-1/2",
            "abandoned",
        )
    assert rating_rows() == [(1200, 0, 0, 1)] * 2


def test_player_who_never_connected_gets_the_worker_grace(auth_client: TestClient) -> None:
    game_id, white, _ = rated_game(auth_client)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        # White has waited long enough, but the worker started only 30 s ago.
        gone(game_id, "black", 600)
        started(auth_client, 30)
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        started(auth_client, 61)
        sweep(auth_client)
        assert game_row(game_id, "status, result, termination") == ("finished", "1-0", "abandoned")


def test_both_players_gone_leaves_it_to_the_clocks(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w, connect(auth_client, game_id, black) as b:
        frame(w), frame(b)
    assert game_row(game_id, "white_gone_at IS NOT NULL, black_gone_at IS NOT NULL") == (
        True,
        True,
    )
    gone(game_id, "white", 600)
    gone(game_id, "black", 600)
    sweep(auth_client)
    assert game_row(game_id, "status") == ("active",)


def test_first_player_back_does_not_win_at_once(auth_client: TestClient) -> None:
    """Both dropped (say, one shared Wi-Fi): the grace runs only while the opponent stays."""
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w, connect(auth_client, game_id, black) as b:
        frame(w), frame(b)
    gone(game_id, "white", 600)
    gone(game_id, "black", 600)
    with connect(auth_client, game_id, black) as b:
        first = frame(b)
        assert first["forfeit"]["color"] == "w" and first["forfeit"]["ms"] > 55000
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        gone(game_id, "white", 40)
        # A second tab of the waiting player does not restart the countdown.
        assert state(auth_client, game_id, black)["forfeit"]["ms"] < 21000
        gone(game_id, "white", 61)
        sweep(auth_client)
        assert game_row(game_id, "status, result, termination") == ("finished", "0-1", "abandoned")


def test_waiting_player_reloading_keeps_the_time_already_served(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w, connect(auth_client, game_id, black) as b:
        frame(w), frame(b)
    gone(game_id, "white", 50)  # Black left just now, after White had been away for 50 s.
    with connect(auth_client, game_id, black) as b:
        assert frame(b)["forfeit"]["ms"] < 15000


def test_crash_restart_gets_a_fresh_grace_window(auth_client: TestClient) -> None:
    game_id, white, black = rated_game(auth_client)
    # A crashed process left Black's row behind; its finally never set gone_at.
    execute(
        f"INSERT INTO game_presence (connection_id, game_id, user_id, last_seen) "
        f"SELECT :connection, id, black_user_id, {AGO} FROM games WHERE id=:id",
        connection=str(uuid4()),
        id=game_id,
        seconds=300,
    )
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w:
        # White was away too, so the grace starts when White is back, not at the restart.
        assert frame(w)["forfeit"]["ms"] > 55000
        # From here White has stayed; the restart itself still gives a fresh window.
        gone(game_id, "black", 600)
        started(auth_client, 10)
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        view = state(auth_client, game_id, white)
        assert view["presence"] == {"white": True, "black": False}
        assert view["forfeit"]["color"] == "b"
        assert 45000 < view["forfeit"]["ms"] <= 50000
        # The stale row's last_seen also counts: seen 30 s ago is not yet due.
        started(auth_client, 3600)
        stale(game_id, 30)
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        assert 25000 < state(auth_client, game_id, white)["forfeit"]["ms"] <= 30000
        stale(game_id, 61)
        sweep(auth_client)
        assert game_row(game_id, "status, result, termination") == ("finished", "1-0", "abandoned")


def test_due_flag_wins_over_forfeit(auth_client: TestClient) -> None:
    game_id, white, _ = rated_game(auth_client)
    started(auth_client, 3600)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        # White (present, to move) has flagged; Black (absent) is also due to forfeit.
        execute(
            "UPDATE games SET turn_started_at=clock_timestamp() - interval '181 seconds', "
            "black_gone_at=clock_timestamp() - interval '5 minutes' WHERE id=:id",
            id=game_id,
        )
        sweep(auth_client)
        assert game_row(game_id, "status, result, termination") == ("finished", "0-1", "timeout")
    assert execute("SELECT count(*) FROM rating_changes WHERE game_id=:id", id=game_id) == [(2,)]


def test_unrated_game_never_forfeits(auth_client: TestClient) -> None:
    game_id, white, black = room(auth_client)
    started(auth_client, 3600)
    execute("UPDATE games SET first_move_deadline=NULL WHERE id=:id", id=game_id)
    with connect(auth_client, game_id, white) as w:
        frame(w)
        with connect(auth_client, game_id, black) as b:
            frame(b)
        seen(w, white=True, black=False)
        gone(game_id, "black", 600)
        sweep(auth_client)
        assert game_row(game_id, "status") == ("active",)
        assert state(auth_client, game_id, white)["forfeit"] is None


def test_computer_game_has_no_presence(auth_client: TestClient) -> None:
    token = player(auth_client, "alice")
    game_id = create(auth_client, token, 1, color="w")
    started(auth_client, 3600)
    with connect(auth_client, game_id, token) as ws:
        first = frame(ws)
        assert first["presence"] == {"white": False, "black": False}
        assert first["forfeit"] is None
        assert execute("SELECT count(*) FROM game_presence") == [(0,)]
    sweep(auth_client)
    assert game_row(game_id, "status, white_gone_at, activity_version") == ("active", None, 0)


def test_first_move_phase_never_forfeits(auth_client: TestClient) -> None:
    game_id, first, _ = ranked_room(auth_client)
    started(auth_client, 3600)
    # Keep the abort deadline in the future: the 30 s abort rule decides this phase.
    execute(
        "UPDATE games SET first_move_deadline=clock_timestamp() + interval '20 seconds' "
        "WHERE id=:id",
        id=game_id,
    )
    with connect(auth_client, game_id, first) as ws:
        frame(ws)
        sweep(auth_client)
    assert game_row(game_id, "status") == ("active",)


def test_sweep_deletes_presence_rows_a_crash_left_behind(auth_client: TestClient) -> None:
    game_id, _, _ = rated_game(auth_client)
    for seconds in (2 * 86400, 86400 + 60, 3600):
        execute(
            "INSERT INTO game_presence (connection_id, game_id, user_id, last_seen) "
            f"SELECT :connection, id, black_user_id, {AGO} FROM games WHERE id=:id",
            connection=str(uuid4()),
            id=game_id,
            seconds=seconds,
        )
    sweep(auth_client)
    [(oldest,)] = execute("SELECT clock_timestamp() - min(last_seen) FROM game_presence")
    assert rows(game_id, "black") == 1 and 3500 < oldest.total_seconds() < 3700


def test_one_failing_forfeit_keeps_the_rest_of_the_sweep(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    bad, white, _ = rated_game(auth_client)
    [(opponent,)] = execute(
        "SELECT u.username FROM games g JOIN users u ON u.id=g.black_user_id WHERE g.id=:id",
        id=bad,
    )
    good, flagged = (
        auth_client.post(
            "/api/v1/games",
            json={"opponent": opponent, "time_control": "3+2"},
            headers=bearer(white),
        ).json()["id"]
        for _ in range(2)
    )
    execute(
        "UPDATE games SET rated=true, first_move_deadline=NULL, "
        "turn_started_at=clock_timestamp() WHERE id=:id",
        id=good,
    )
    execute(
        "UPDATE games SET first_move_deadline=NULL, "
        "turn_started_at=clock_timestamp() - interval '200 seconds' WHERE id=:id",
        id=flagged,
    )
    # White is live in both rated games; Black never connected.
    execute(
        "INSERT INTO game_presence (connection_id, game_id, user_id, last_seen) "
        "SELECT gen_random_uuid(), id, white_user_id, clock_timestamp() FROM games "
        "WHERE id IN (:bad, :good)",
        bad=bad,
        good=good,
    )
    started(auth_client, 3600)
    settle = clocks.settle_ratings

    async def failing(session: Any, game: Game) -> None:
        if game.id == UUID(bad):
            raise RuntimeError("broken game")
        await settle(session, game)

    monkeypatch.setattr(clocks, "settle_ratings", failing)
    sweep(auth_client)
    assert game_row(bad, "status, result, termination, white_remaining_ms") == (
        "active",
        "*",
        None,
        180000,
    )
    assert game_row(good, "status, result, termination") == ("finished", "1-0", "abandoned")
    assert game_row(flagged, "status, termination") == ("finished", "timeout")
    assert execute("SELECT game_id::text FROM rating_changes GROUP BY game_id") == [(good,)]


def test_open_sockets_keep_refreshing_last_seen(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(presence, "REFRESH_SECONDS", 0.02)
    game_id, white, _ = room(auth_client)
    with connect(auth_client, game_id, white) as ws:
        frame(ws)
        execute("UPDATE game_presence SET last_seen=clock_timestamp()-interval '1 hour'")
        # Bounded wait for the next refresh; no fixed sleep.
        deadline = time.monotonic() + 5
        while execute(
            "SELECT count(*) FROM game_presence "
            "WHERE last_seen < clock_timestamp()-interval '1 minute'"
        ) != [(0,)]:
            assert time.monotonic() < deadline, "presence was never refreshed"
            time.sleep(0.02)
    assert execute("SELECT count(*) FROM game_presence") == [(0,)]


async def test_a_failing_refresh_is_logged_and_retried(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(presence, "REFRESH_SECONDS", 0)
    attempts: list[int] = []

    class Down:
        def sessions(self) -> Any:
            attempts.append(1)
            raise OperationalError("UPDATE game_presence", {}, Exception("down"))

    task = asyncio.create_task(presence.keep_alive(cast(Database, Down()), uuid4()))
    async with asyncio.timeout(5):
        while len(attempts) < 3:
            await asyncio.sleep(0)
    assert not task.done()
    await cancel(task)
    assert caplog.text.count("Presence refresh failed") >= 2


def test_one_failing_flag_keeps_the_other_flags(
    auth_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A game that breaks settlement must not hold back every other flag in the batch.
    It stays due, so each sweep retries it; its traceback is logged only the first time."""
    white = register(auth_client, "whiteplayer")
    player(auth_client, "blackplayer")
    bad, good = (
        auth_client.post(
            "/api/v1/games",
            json={"opponent": "blackplayer", "time_control": "3+2"},
            headers=bearer(white),
        ).json()["id"]
        for _ in range(2)
    )
    execute(
        "UPDATE games SET first_move_deadline=NULL, "
        "turn_started_at=clock_timestamp() - interval '200 seconds' WHERE id IN (:bad, :good)",
        bad=bad,
        good=good,
    )
    settle = clocks.settle_ratings

    async def failing(session: Any, game: Game) -> None:
        if game.id == UUID(bad):
            raise RuntimeError("broken game")
        await settle(session, game)

    monkeypatch.setattr(clocks, "settle_ratings", failing)
    sweep(auth_client)
    assert game_row(bad, "status, result, termination") == ("active", "*", None)
    assert game_row(good, "status, result, termination") == ("finished", "0-1", "timeout")
    sweep(auth_client)
    assert game_row(bad, "status, result, termination") == ("active", "*", None)
    assert caplog.text.count(f"Flag deferred: game {bad} failed") == 1
    assert caplog.text.count("RuntimeError: broken game") == 1
