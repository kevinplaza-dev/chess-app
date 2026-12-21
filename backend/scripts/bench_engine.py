"""Reproducible engine and computer-opponent timings. Not part of any test run.

Run from backend (or in the test image, see docs/perf/ENGINE_AI.md):
    python scripts/bench_engine.py [perft|search|pruning|loop|restore|pgn|profile|all] [--runs N]

Numbers depend on the CPU and its load; record `uptime` alongside them.
"""

import argparse
import asyncio
import cProfile
import io
import math
import pstats
import random
import statistics
import sys
import time
from pathlib import Path
from typing import Any
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.chess import START_FEN, Game, Position, perft, san, search  # noqa: E402
from app.chess.pgn import export_pgn, parse_pgn  # noqa: E402
from app.services.computer import WORKERS, ComputerPlayer, ComputerTurn  # noqa: E402
from app.services.engine_cache import EngineCache  # noqa: E402

POSITIONS = {
    "start": START_FEN,
    "kiwipete": "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    "middlegame": "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    "endgame": "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "promotion": "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    "en_passant": "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
}
# Published counts (chessprogramming.org) where available; checked on every run.
PERFT = (
    ("start", 4, 197_281),
    ("kiwipete", 3, 97_862),
    ("middlegame", 3, 89_890),
    ("endgame", 4, 43_238),
    ("promotion", 3, 9_467),
    ("en_passant", 3, None),
)
LEVELS = {1: "Easy", 2: "Medium", 3: "Hard"}


def summary(samples: list[float]) -> str:
    ordered = sorted(samples)
    p95 = ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)]
    return f"median {statistics.median(ordered):.3f}s p95 {p95:.3f}s max {ordered[-1]:.3f}s"


def bench_perft(runs: int) -> None:
    print("## perft (legal move generation + _apply)")
    for name, depth, expected in PERFT:
        position = Position.from_fen(POSITIONS[name])
        times, count = [], 0
        for _ in range(runs):
            started = time.perf_counter()
            count = perft(position, depth)
            times.append(time.perf_counter() - started)
        assert expected is None or count == expected, (name, count, expected)
        rate = count / statistics.median(times)
        print(f"{name:11} d{depth} leaves {count:>7} {summary(times)} {rate:,.0f} leaves/s")


class _Recorder(search._Budget):
    """Same slots and visit() as _Budget; only remembers the last instance."""

    __slots__ = ()
    last: "search._Budget | None" = None

    def __init__(self, deadline: float, remaining: int) -> None:
        super().__init__(deadline, remaining)
        type(self).last = self


def _depth_reached(fen: str, level: int) -> int:
    """Separate pass: count completed root iterations (the wrapper costs a little time)."""
    original, reached = search._minimax, 0

    def wrapped(*args: Any) -> Any:
        nonlocal reached
        result = original(*args)
        if args[2] == 0:
            reached = max(reached, args[1])
        return result

    search._minimax = wrapped  # type: ignore[assignment]
    try:
        search.choose_move(fen, level)
    finally:
        search._minimax = original
    return reached


def bench_search(runs: int) -> None:
    print("## choose_move per difficulty (single process, wall time)")
    original = search._Budget
    search._Budget = _Recorder  # type: ignore[misc]
    for level, label in LEVELS.items():
        plies, seconds, limit = search._LIMITS[level]
        print(f"### {label} (level {level}): max {plies} plies, {seconds}s, {limit} nodes")
        for name, fen in POSITIONS.items():
            times, nodes, stops = [], [], set()
            for _ in range(runs):
                started = time.perf_counter()
                search.choose_move(fen, level)
                elapsed = time.perf_counter() - started
                budget = _Recorder.last
                assert budget is not None
                used = limit - budget.remaining
                times.append(elapsed)
                nodes.append(used)
                if budget.remaining <= 0:
                    stops.add("nodes")
                elif time.monotonic() >= budget.deadline:
                    stops.add("time")
                elif time.monotonic() >= budget.deadline - seconds / 2:
                    stops.add("half")  # Another ply would not have fitted.
                else:
                    stops.add("depth")
            depth = _depth_reached(fen, level)
            rate = statistics.median(nodes) / statistics.median(times)
            print(
                f"{name:11} {summary(times)} nodes median {statistics.median(nodes):>6.0f}"
                f" ({rate:,.0f}/s) stop {'/'.join(sorted(stops))} depth {depth}"
            )
    search._Budget = original  # type: ignore[misc]


def bench_pruning() -> None:
    """Alpha-beta visits at a fixed depth versus every node of the full-width tree."""
    print("## alpha-beta pruning at depth 3 (no limits)")
    for name, fen in POSITIONS.items():
        position = Position.from_fen(fen)
        budget = search._Budget(math.inf, 10**9)
        started = time.perf_counter()
        search._minimax(position, 3, 0, -search._MATE, search._MATE, budget)
        elapsed = time.perf_counter() - started
        visited = 10**9 - budget.remaining
        full = sum(perft(position, depth) for depth in range(4))
        print(
            f"{name:11} visited {visited:>6} of {full:>6} full-width nodes "
            f"({100 * visited / full:.1f}%) in {elapsed:.3f}s"
        )


async def _loop_lag(work: Any) -> tuple[float, list[float]]:
    """Run work while a 10 ms ticker records how late the event loop wakes it."""
    lags: list[float] = []
    done = False

    async def ticker() -> None:
        while not done:
            planned = time.perf_counter() + 0.010
            await asyncio.sleep(0.010)
            lags.append(time.perf_counter() - planned)

    task = asyncio.create_task(ticker())
    started = time.perf_counter()
    await work
    elapsed = time.perf_counter() - started
    done = True
    await task
    return elapsed, lags


async def _bench_loop(runs: int) -> None:
    # search() never touches the database or notifications.
    player = ComputerPlayer(None, None)  # type: ignore[arg-type]

    def turn(fen: str) -> ComputerTurn:
        return ComputerTurn(uuid4(), 0, fen, 3, uuid4())

    hard = [POSITIONS["kiwipete"], POSITIONS["middlegame"]]
    try:
        elapsed, lags = await _loop_lag(player.search(turn(START_FEN)))
        print(
            f"cold pool (spawns worker) + Hard start: {elapsed:.3f}s, "
            f"loop lag max {max(lags) * 1000:.1f}ms"
        )
        for _ in range(runs):
            work = asyncio.gather(*(player.search(turn(fen)) for fen in hard))
            elapsed, lags = await _loop_lag(work)
            print(
                f"2 Hard searches at once: {elapsed:.3f}s, ticks {len(lags)}, loop lag "
                f"median {statistics.median(lags) * 1000:.2f}ms max {max(lags) * 1000:.2f}ms"
            )
        work = asyncio.gather(*(player.search(turn(fen)) for fen in hard + hard))
        elapsed, lags = await _loop_lag(work)
        print(
            f"4 Hard searches on {WORKERS} worker (queued): {elapsed:.3f}s, "
            f"loop lag max {max(lags) * 1000:.2f}ms"
        )
        # Thread work shares the GIL with the loop (cold history replay, PGN import).
        moves = _long_game(500)
        restore = asyncio.to_thread(EngineCache().restore, uuid4(), 0, START_FEN, moves)
        elapsed, lags = await _loop_lag(restore)
        print(
            f"thread: cold restore of 500 plies {elapsed:.3f}s, loop lag "
            f"median {statistics.median(lags) * 1000:.2f}ms max {max(lags) * 1000:.2f}ms"
        )
    finally:
        await player.close()


def bench_loop(runs: int) -> None:
    print("## event loop while ComputerPlayer.search runs Hard searches (real process pool)")
    asyncio.run(_bench_loop(runs))


def _long_game(plies: int) -> tuple[str, ...]:
    """A seeded random legal game of exactly plies moves (tries seeds until one lasts)."""
    for seed in range(100):
        rng, game, moves = random.Random(seed), Game(), list[str]()
        while len(moves) < plies and game.outcome() is None:
            move = rng.choice(sorted(game.position.legal_moves(), key=lambda m: m.uci()))
            game.push(move)
            moves.append(move.uci())
        if len(moves) == plies:
            return tuple(moves)
    raise RuntimeError(f"no seed reached {plies} plies")


def bench_restore(runs: int) -> None:
    """The move path rebuilds history in a worker thread; a cache miss replays every move."""
    print("## EngineCache.restore (run in a thread by services.games.play)")
    for plies in (40, 120, 300, 500):
        moves = _long_game(plies)
        cold, warm = [], []
        for _ in range(runs):
            cache = EngineCache()
            started = time.perf_counter()
            cache.restore(uuid4(), 0, START_FEN, moves)
            cold.append(time.perf_counter() - started)
            game_id = uuid4()
            cache.restore(game_id, 0, START_FEN, moves[:-1])
            started = time.perf_counter()
            cache.restore(game_id, 1, START_FEN, moves)
            warm.append(time.perf_counter() - started)
        print(f"{len(moves):>3} plies cold {summary(cold)} | one new ply {summary(warm)}")


def bench_pgn(runs: int) -> None:
    """Import parses SAN against a full replay; it runs in a thread behind a capacity limiter."""
    print("## PGN import (parse_pgn) and export")
    for plies in (120, 300, 500):
        moves = _long_game(plies)
        game, sans = Game(), []
        for uci in moves:
            sans.append(san(game.position, uci))
            game.push(uci)
        text = export_pgn({"Result": "*"}, START_FEN, sans)
        parsed, exported = [], []
        for _ in range(runs):
            started = time.perf_counter()
            parse_pgn(text)
            parsed.append(time.perf_counter() - started)
            started = time.perf_counter()
            export_pgn({"Result": "*"}, START_FEN, sans)
            exported.append(time.perf_counter() - started)
        print(
            f"{plies:>3} plies ({len(text):,} B) parse {summary(parsed)} "
            f"| export {summary(exported)}"
        )


def bench_profile() -> None:
    print("## cProfile (top 12 by own time)")
    jobs = {
        "perft kiwipete d3": lambda: perft(Position.from_fen(POSITIONS["kiwipete"]), 3),
        "Hard choose_move middlegame": lambda: search.choose_move(POSITIONS["middlegame"], 3),
    }
    for label, job in jobs.items():
        profiler = cProfile.Profile()
        profiler.runcall(job)
        out = io.StringIO()
        pstats.Stats(profiler, stream=out).sort_stats("tottime").print_stats(12)
        lines = out.getvalue().splitlines()
        start = next(i for i, line in enumerate(lines) if "ncalls" in line)
        print(f"### {label}")
        print("\n".join(line for line in lines[start - 2 : start + 13] if line.strip()))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "section",
        nargs="?",
        default="all",
        choices=["perft", "search", "pruning", "loop", "restore", "pgn", "profile", "all"],
    )
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args()
    sections = {
        "perft": lambda: bench_perft(args.runs),
        "search": lambda: bench_search(args.runs),
        "pruning": bench_pruning,
        "loop": lambda: bench_loop(args.runs),
        "restore": lambda: bench_restore(args.runs),
        "pgn": lambda: bench_pgn(args.runs),
        "profile": bench_profile,
    }
    for name, run in sections.items():
        if args.section in (name, "all"):
            run()


if __name__ == "__main__":
    main()
