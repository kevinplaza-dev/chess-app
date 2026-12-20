"""Black-box search checks using the existing legal move and adjudication APIs."""

import time

import pytest

from app.chess import START_FEN, ChessError, Game, Outcome, Position, search
from app.chess.search import choose_move, evaluate, search_value

MATE_IN_TWO = "1k6/5Q2/3K4/8/8/8/8/8 w - - 0 1"
CAPTURES = "6k1/8/8/3q4/2P1Pr2/4P3/8/3R2K1 w - - 0 1"
KIWIPETE = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"


def reference(position: Position, depth: int, ply: int = 0) -> int:
    """Exhaust every branch. Only the static evaluation is shared with search."""
    outcome = Game(position).outcome()
    if outcome is not None:
        return {"1-0": 100_000 - ply, "0-1": ply - 100_000, "1/2-1/2": 0}[outcome.result]
    if position.halfmove_clock >= 100:
        return 0
    if depth == 0:
        return evaluate(position)
    scores = [reference(position.play(m), depth - 1, ply + 1) for m in position.legal_moves()]
    return max(scores) if position.turn == "w" else min(scores)


@pytest.mark.parametrize(
    ("fen", "depth"),
    [
        (START_FEN, 2),
        (CAPTURES, 2),
        ("7k/8/8/8/8/8/1p6/6K1 b - - 0 1", 3),
        ("7k/8/8/3pP3/8/8/8/K7 w - d6 0 2", 3),
        ("7k/8/8/8/8/8/1R6/K7 b - - 99 1", 1),
        (MATE_IN_TWO, 3),
    ],
)
def test_fixed_depth_matches_exhaustive_minimax(fen: str, depth: int) -> None:
    position = Position.from_fen(fen)
    expected = reference(position, depth)
    assert search_value(position, depth) == expected
    assert position.fen() == fen


def test_pruning_reduces_leaf_evaluations(monkeypatch: pytest.MonkeyPatch) -> None:
    leaves = 0

    def counted(position: Position) -> int:
        nonlocal leaves
        leaves += 1
        return evaluate(position)

    monkeypatch.setattr(search, "evaluate", counted)
    expected = reference(Position.start(), 2)  # Exhaustive: 20 x 20 = 400 leaves.
    assert search_value(Position.start(), 2) == expected
    assert 0 < leaves < 400


def test_capture_order_prefers_valuable_victim_then_cheaper_attacker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = Position.from_fen(CAPTURES)
    visited: list[Position] = []

    def record(position: Position) -> int:
        visited.append(position)
        return evaluate(position)

    monkeypatch.setattr(search, "evaluate", record)
    search_value(root, 1)
    assert set(visited[:2]) == {root.play("c4d5"), root.play("e4d5")}
    assert visited[2:4] == [root.play("d1d5"), root.play("e3f4")]


def test_evaluation_rewards_material_and_piece_placement_from_white_perspective() -> None:
    white = Position.from_fen("7k/8/8/8/8/8/P7/1N4K1 w - - 0 1")
    black = Position.from_fen("1n4k1/p7/8/8/8/8/8/7K b - - 0 1")
    assert evaluate(white) > 0 > evaluate(black)
    assert evaluate(white.play("b1c3")) > evaluate(white.play("b1a3"))
    assert evaluate(black.play("b8c6")) < evaluate(black.play("b8a6"))


@pytest.mark.parametrize(
    ("fen", "expected"),
    [
        ("7k/6Q1/6K1/8/8/8/8/8 b - - 100 51", 100_000),
        ("8/8/8/8/8/6k1/6q1/7K w - - 150 76", -100_000),
        ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", 0),
        ("7k/8/8/8/8/8/5n2/K7 b - - 0 1", 0),
        ("7k/8/8/8/8/8/1R6/K7 w - - 100 51", 0),
    ],
)
def test_terminal_positions_override_static_evaluation(fen: str, expected: int) -> None:
    position = Position.from_fen(fen)
    assert search_value(position, 0) == search_value(position, 2) == expected
    assert choose_move(fen, 3) is None


@pytest.mark.parametrize(
    ("fen", "mate", "score"),
    [
        ("7k/8/5KQ1/8/8/8/8/8 w - - 99 51", "g6g7", 99_999),
        ("8/8/8/8/8/5kq1/8/7K b - - 99 51", "g3g2", -99_999),
    ],
)
@pytest.mark.parametrize("level", [1, 2, 3])
def test_mate_in_one_beats_fifty_move_draw(fen: str, mate: str, score: int, level: int) -> None:
    assert choose_move(fen, level) == mate
    assert search_value(Position.from_fen(fen), 1) == score


def test_hard_forces_mate_in_two_against_every_defense() -> None:
    position = Position.from_fen(MATE_IN_TWO)
    assert search_value(position, 3) == 99_997
    first = choose_move(MATE_IN_TWO, 3)
    assert first == "d6c6"
    after = position.play(first)
    assert {m.uci() for m in after.legal_moves()} == {"b8a8", "b8c8"}
    for defense in after.legal_moves():
        reply = after.play(defense)
        finish = choose_move(reply.fen(), 3)
        assert finish is not None
        assert Game(reply.play(finish)).outcome() == Outcome("1-0", "checkmate")


@pytest.mark.parametrize(("level", "seconds"), [(1, 0.10), (2, 0.45), (3, 1.50)])
def test_busy_position_returns_legal_move_within_budget(level: int, seconds: float) -> None:
    legal = {m.uci() for m in Position.from_fen(KIWIPETE).legal_moves()}
    start = time.monotonic()
    move = choose_move(KIWIPETE, level)
    elapsed = time.monotonic() - start
    assert move in legal
    assert elapsed <= seconds + 0.50  # Allow for OS scheduling on shared test runners.


def test_timeout_before_first_depth_still_returns_a_legal_move(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0

    def first_leaf(position: Position) -> int:
        nonlocal calls
        calls += 1
        return evaluate(position)

    # Each leaf costs 120 ms. Easy has 100 ms for the entire search.
    monkeypatch.setattr(time, "monotonic", lambda: calls * 0.12)
    monkeypatch.setattr(search, "evaluate", first_leaf)
    assert choose_move(START_FEN, 1) in {m.uci() for m in Position.start().legal_moves()}
    assert 0 < calls < 20


def test_interrupted_second_depth_preserves_completed_first_depth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target = Position.start().play("h2h4")
    replies = 0

    def slow_reply(position: Position) -> int:
        nonlocal replies
        if position.turn == "b":
            return 100 if position == target else 0
        replies += 1
        return 200

    # Each reply costs 500 ms. Medium has 450 ms for the entire search.
    monkeypatch.setattr(time, "monotonic", lambda: replies * 0.50)
    monkeypatch.setattr(search, "evaluate", slow_reply)
    assert choose_move(START_FEN, 2) == "h2h4"
    assert 0 < replies < 20


def test_medium_limits_nodes_even_when_time_does_not_advance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    leaves = 0
    depths: set[int] = set()

    def prefer_losing_material(position: Position) -> int:
        nonlocal leaves
        leaves += 1
        depths.add(2 * (position.fullmove_number - 1) + (position.turn == "b"))
        # Make captures poor candidates so alpha-beta has fewer early cutoffs.
        return -evaluate(position)

    monkeypatch.setattr(time, "monotonic", lambda: 0.0)
    monkeypatch.setattr(search, "evaluate", prefer_losing_material)
    move = choose_move(KIWIPETE, 2)
    assert move in {m.uci() for m in Position.from_fen(KIWIPETE).legal_moves()}
    assert depths == {1, 2, 3}
    assert leaves <= 10_000  # Internal nodes count too. Leaves alone must fit.


@pytest.mark.parametrize("level", [-1, 0, 4, True, False, 2.0, "1", None])
def test_bad_level(level: object) -> None:
    with pytest.raises(ChessError):
        choose_move(START_FEN, level)  # type: ignore[arg-type]


@pytest.mark.parametrize("depth", [-1, True, False, 2.0, "1", None])
def test_bad_depth(depth: object) -> None:
    with pytest.raises(ChessError):
        search_value(Position.start(), depth)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "fen", ["", None, "8/8/8/8/8/8/8/8 w - - 0 1", "8/8/8/8/8/8/k7/K7 b - - 0 1"]
)
def test_bad_position(fen: object) -> None:
    with pytest.raises(ChessError):
        choose_move(fen, 2)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("fen", "finished"),
    [
        (START_FEN, 4),  # Depth 5 alone needs 50,666 positions, over the 50,000 cap.
        ("8/8/8/4k3/8/8/8/R3K3 w - - 0 1", 5),  # Simple endgames finish depth 5.
    ],
)
def test_hard_deepest_finished_depth_matches_docs(
    monkeypatch: pytest.MonkeyPatch, fen: str, finished: int
) -> None:
    # Time never advances, so only the node cap stops the search. PHASE10.md relies on this.
    completed: list[int] = []
    minimax = search._minimax

    def record(position, depth, ply, alpha, beta, budget, moves=None):  # type: ignore[no-untyped-def]
        result = minimax(position, depth, ply, alpha, beta, budget, moves)
        if ply == 0:
            completed.append(depth)
        return result

    monkeypatch.setattr(time, "monotonic", lambda: 0.0)
    monkeypatch.setattr(search, "_minimax", record)
    choose_move(fen, 3)
    assert max(completed) == finished
