"""Seed a development database with realistic volume for query-plan measurements.

Development database only: refuses APP_ENV=production and refuses to run twice.
Run from backend (or the api container): python scripts/seed_perf.py

Creates 300 players (perf_0000..perf_0299, password "Perf-password-12345"), 6,000
finished games built from 60 random legal games generated with the app's engine
(~430k moves in all), rating_changes for every rated game, some chat, 40 active games
and 2,000 expired throttle rows.
perf_0000 plays 1,500 of the games, so per-player queries see a heavy account.
docs/perf/DATABASE_WEBSOCKET.md lists the measurements taken on this data.
"""

import argparse
import io
import os
import random
import sys
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

import bcrypt
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.chess import Game as EngineGame  # noqa: E402
from app.chess import san  # noqa: E402
from app.chess.engine import START_FEN  # noqa: E402
from app.services.clocks import PRESETS  # noqa: E402
from app.services.notifications import psycopg_dsn  # noqa: E402
from app.services.ratings import WHITE_SCORES, elo_delta  # noqa: E402

USERS = 300
GAMES = 6000
HEAVY_GAMES = 1500
ACTIVE_GAMES = 40
POOL = 60
PASSWORD = "Perf-password-12345"
TERMINATIONS = {
    "checkmate": "checkmate",
    "stalemate": "stalemate",
    "insufficient_material": "insufficient_material",
    "fivefold_repetition": "repetition",
    "seventy_five_moves": "seventy_five_move",
}


def random_game(rng: random.Random) -> tuple[list[tuple[str, str, str]], tuple[str, str] | None]:
    """Up to 140 plies of random legal play: [(uci, san, fen_after)], board outcome or None."""
    engine = EngineGame()
    moves = []
    for _ in range(rng.randint(20, 140)):
        if engine.outcome() is not None:
            break
        move = rng.choice(engine.position.legal_moves())
        notation = san(engine.position, move)
        engine.push(move)
        moves.append((move.uci(), notation, engine.position.fen()))
    outcome = engine.outcome()
    return moves, (outcome.result, TERMINATIONS[outcome.reason]) if outcome else None


def copy_rows(
    cursor: psycopg.Cursor, table: str, columns: str, rows: list[tuple[object, ...]]
) -> None:
    buffer = io.StringIO()
    for row in rows:
        buffer.write("\t".join("\\N" if v is None else str(v) for v in row) + "\n")
    with cursor.copy(f"COPY {table} ({columns}) FROM STDIN") as copy:
        copy.write(buffer.getvalue())


def main() -> None:
    argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    ).parse_args()
    if os.getenv("APP_ENV") == "production":
        raise SystemExit("seed_perf.py is for development databases only.")
    rng = random.Random(15)
    pool = [random_game(rng) for _ in range(POOL)]
    password_hash = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(rounds=4)).decode()
    now = datetime.now(UTC)
    with psycopg.connect(psycopg_dsn(os.environ["DATABASE_URL"])) as connection:
        cursor = connection.cursor()
        cursor.execute("SELECT count(*) FROM users WHERE username LIKE 'perf\\_%'")
        if cursor.fetchone()[0]:  # type: ignore[index]
            raise SystemExit("Already seeded (perf_ users exist).")
        users = [uuid.uuid4() for _ in range(USERS)]
        copy_rows(
            cursor,
            "users",
            "id, username, email, password_hash, created_at",
            [
                (
                    u,
                    f"perf_{i:04d}",
                    f"perf_{i:04d}@example.com",
                    password_hash,
                    now - timedelta(days=200),
                )
                for i, u in enumerate(users)
            ],
        )
        ratings = {(u, s): 1200 for u in users for s in ("bullet", "blitz", "rapid")}
        counts: dict[tuple[uuid.UUID, str], list[int]] = defaultdict(lambda: [0, 0, 0])
        games: list[tuple[object, ...]] = []
        moves: list[tuple[object, ...]] = []
        changes: list[tuple[object, ...]] = []
        messages: list[tuple[object, ...]] = []
        controls = list(PRESETS.items())
        # Oldest first, so the rating ledger chains like real play.
        starts = sorted(
            now - timedelta(seconds=rng.randint(3600, 180 * 86400)) for _ in range(GAMES)
        )
        for index, created in enumerate(starts):
            game_id = uuid.uuid4()
            white = users[0] if index % (GAMES // HEAVY_GAMES) == 0 else rng.choice(users)
            black = rng.choice(
                [u for u in users[:20] if u != white] if rng.random() < 0.3 else users
            )
            while black == white:
                black = rng.choice(users)
            if rng.random() < 0.5:
                white, black = black, white
            kind = "computer" if rng.random() < 0.1 else "multiplayer"
            rated = kind == "multiplayer" and rng.random() < 0.75
            control, (initial, increment, speed) = rng.choice(controls)
            plies, outcome = rng.choice(pool)
            result, termination = outcome or rng.choice(
                [
                    ("1-0", "resignation"),
                    ("0-1", "resignation"),
                    ("1-0", "timeout"),
                    ("0-1", "timeout"),
                    ("1/2-1/2", "agreement"),
                ]
            )
            ended = created + timedelta(seconds=10 * len(plies) + 30)
            seats: tuple[uuid.UUID | None, uuid.UUID | None] = (white, black)
            if kind == "computer":
                seats = (white, None) if rng.random() < 0.5 else (None, black)
            fen = plies[-1][2]
            games.append(
                (
                    game_id,
                    kind,
                    "finished",
                    seats[0],
                    seats[1],
                    rng.randint(1, 3) if kind == "computer" else None,
                    rated,
                    speed.value,
                    initial,
                    increment,
                    START_FEN,
                    fen,
                    len(plies),
                    len(plies),
                    initial // 2,
                    initial // 3,
                    created if kind == "multiplayer" else None,
                    result,
                    termination,
                    ended,
                    created,
                )
            )
            for ply, (uci, notation, fen_after) in enumerate(plies, 1):
                moves.append(
                    (
                        game_id,
                        ply,
                        uuid.uuid4(),
                        uci,
                        notation,
                        fen_after,
                        initial // 2,
                        initial // 3,
                        created + timedelta(seconds=10 * ply),
                    )
                )
            if kind == "multiplayer" and rng.random() < 0.1:
                for n in range(5):
                    author = white if n % 2 == 0 else black
                    messages.append(
                        (
                            game_id,
                            author,
                            uuid.uuid4(),
                            f"good game {n}",
                            created + timedelta(seconds=n),
                        )
                    )
            if rated:
                w, b = ratings[(white, speed.value)], ratings[(black, speed.value)]
                delta = elo_delta(w, b, WHITE_SCORES[result])
                ratings[(white, speed.value)], ratings[(black, speed.value)] = w + delta, b - delta
                changes += [
                    (game_id, white, speed.value, w, w + delta, ended),
                    (game_id, black, speed.value, b, b - delta, ended),
                ]
                score = WHITE_SCORES[result]
                for player, own in ((white, score), (black, 1 - score)):
                    counts[(player, speed.value)][0 if own == 1 else 1 if own == 0 else 2] += 1
        for index in range(ACTIVE_GAMES):
            white, black = rng.sample(users, 2)
            initial, increment, speed = PRESETS[controls[index % len(controls)][0]]
            games.append(
                (
                    uuid.uuid4(),
                    "multiplayer",
                    "active",
                    white,
                    black,
                    None,
                    False,
                    speed.value,
                    initial,
                    increment,
                    START_FEN,
                    START_FEN,
                    0,
                    0,
                    10_800_000,
                    10_800_000,
                    now,
                    "*",
                    None,
                    None,
                    now,
                )
            )
        copy_rows(
            cursor,
            "user_ratings",
            "user_id, speed, rating, wins, losses, draws",
            [(u, s, r, *counts[(u, s)]) for (u, s), r in ratings.items()],
        )
        copy_rows(
            cursor,
            "games",
            "id, kind, status, white_user_id, black_user_id, ai_level, rated, speed, "
            "initial_time_ms, increment_ms, initial_fen, current_fen, ply_count, version, "
            "white_remaining_ms, black_remaining_ms, turn_started_at, result, termination, "
            "ended_at, created_at",
            games,
        )
        copy_rows(
            cursor,
            "moves",
            "game_id, ply, client_request_id, uci, san, fen_after, white_remaining_ms, "
            "black_remaining_ms, created_at",
            moves,
        )
        copy_rows(
            cursor,
            "rating_changes",
            "game_id, user_id, speed, rating_before, rating_after, created_at",
            changes,
        )
        copy_rows(
            cursor, "game_messages", "game_id, user_id, request_id, body, created_at", messages
        )
        copy_rows(
            cursor,
            "auth_throttles",
            "key, attempts, expires_at",
            [(uuid.uuid4().hex, 1, now - timedelta(days=2, seconds=i)) for i in range(2000)],
        )
        connection.commit()
        cursor.execute("ANALYZE")
    print(
        f"Seeded {USERS} users, {len(games)} games, {len(moves)} moves, "
        f"{len(changes)} rating changes, {len(messages)} chat messages."
    )


if __name__ == "__main__":
    main()
