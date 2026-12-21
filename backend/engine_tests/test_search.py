"""Black-box search checks using the existing legal move and adjudication APIs."""

import time

import pytest

from app.chess import START_FEN, ChessError, Game, Move, Outcome, Position, search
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


# Black's c7 pawn guards d6, so the queen may look at that pawn but not take it.
GUARDED_PAWN = "4k3/2p5/3p4/8/8/3Q4/8/4K3 w - - 0 1"


def test_only_hard_sees_the_recapture_behind_its_last_ply(monkeypatch: pytest.MonkeyPatch) -> None:
    assert choose_move(GUARDED_PAWN, 1) == "d3d6"  # Easy counts the pawn and stops.
    monkeypatch.setitem(search._LIMITS, 3, (1, 10.0, 50_000))  # The same single ply.
    assert choose_move(GUARDED_PAWN, 3) != "d3d6"


def _quiet_score(fen: str) -> int:
    budget = search._Budget(float("inf"), 10_000)
    return search._quiesce(Position.from_fen(fen), 0, -search._MATE, search._MATE, budget)


def test_quiescence_plays_out_trades_and_never_stands_pat_in_check() -> None:
    settled = Position.from_fen(GUARDED_PAWN)
    assert _quiet_score(GUARDED_PAWN) == evaluate(settled)  # Declining the capture is allowed.
    # The knight forks king and queen. White is up a queen only until the king has moved.
    for fen in ("4k3/8/8/8/8/5n2/3Q4/6K1 w - - 0 1", "6k1/3q4/5N2/8/8/8/8/4K3 b - - 0 1"):
        ahead = evaluate(Position.from_fen(fen))
        assert abs(ahead) > 500 and _quiet_score(fen) == 0  # A lone knight cannot win.
    # Mate and stalemate still outrank the material on the board.
    assert _quiet_score("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1") == search._MATE
    assert _quiet_score("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1") == 0


@pytest.mark.parametrize(
    ("fen", "sign"), [("7k/8/5KQ1/8/8/8/8/8 w - - 0 1", 1), ("8/8/8/8/8/5kq1/8/7K b - - 0 1", -1)]
)
def test_remembered_mate_is_counted_from_the_current_root(fen: str, sign: int) -> None:
    memory, position = search._Memory(), Position.from_fen(fen)
    for ply in (1, 3, 2):  # Mate in one, met at different distances from the root.
        budget = search._Budget(float("inf"), 100)
        score, move = search._minimax(position, 1, ply, -search._MATE, search._MATE, budget, memory)
        assert score == sign * (search._MATE - ply - 1)
        assert move is not None and position.play(move).is_check()
    assert budget.remaining == 99  # The later visits were answered from memory.


@pytest.mark.parametrize("fen", [START_FEN, "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"])
def test_memory_saves_work_without_changing_the_score(
    monkeypatch: pytest.MonkeyPatch, fen: str
) -> None:
    def solve() -> tuple[list[int], int]:
        # Within four plies a position recurs only at the same depth, so scores must agree.
        memory, budget = search._Memory(), search._Budget(float("inf"), 10**6)
        scores = [
            search._minimax(
                Position.from_fen(fen), depth, 0, -search._MATE, search._MATE, budget, memory
            )[0]
            for depth in (1, 2, 3, 4)
        ]
        return scores, 10**6 - budget.remaining

    scores, visited = solve()
    monkeypatch.setattr(search, "_TABLE_SIZE", 0)
    plain_scores, plain_visited = solve()
    assert scores == plain_scores and visited < plain_visited


@pytest.mark.parametrize("shift", [-300, 200])
def test_remembered_bound_is_not_mistaken_for_an_exact_score(shift: int) -> None:
    def solve(alpha: int, beta: int, memory: search._Memory) -> int:
        budget = search._Budget(float("inf"), 10**6)
        return search._minimax(Position.from_fen(KIWIPETE), 2, 1, alpha, beta, budget, memory)[0]

    exact = solve(-search._MATE, search._MATE, search._Memory())
    memory = search._Memory()
    solve(exact + shift, exact + shift + 100, memory)  # Only learns "above" or "below" this.
    assert solve(-search._MATE, search._MATE, memory) == exact


def test_remembered_score_is_not_reused_next_to_the_fifty_move_draw() -> None:
    memory, budget = search._Memory(), search._Budget(float("inf"), 10**9)

    def score(halfmove_clock: int) -> int:
        position = Position.from_fen(f"7k/8/8/8/8/8/1R6/K7 b - - {halfmove_clock} 1")
        return search._minimax(position, 1, 1, -search._MATE, search._MATE, budget, memory)[0]

    assert score(0) > 400
    assert memory.table
    assert score(99) == 0  # Same board, but every move completes the hundredth halfmove.


def test_memory_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    memory, budget = search._Memory(), search._Budget(float("inf"), 10**9)
    monkeypatch.setattr(search, "_TABLE_SIZE", 25)
    search._minimax(Position.start(), 3, 0, -search._MATE, search._MATE, budget, memory)
    assert len(memory.table) == 25


def test_no_new_iteration_after_half_the_time(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = 0.0
    started: list[tuple[int, float]] = []

    def slow_iteration(position: Position, depth: int, *_: object) -> tuple[int, Move]:
        nonlocal clock
        started.append((depth, clock))
        clock += 0.4
        return 0, position.legal_moves()[0]

    monkeypatch.setattr(time, "monotonic", lambda: clock)
    monkeypatch.setattr(search, "_minimax", slow_iteration)
    choose_move(START_FEN, 3)
    assert started == [(1, 0.0), (2, 0.4)]  # Hard has 1.5 s; 0.8 s is past half of it.


@pytest.mark.parametrize("fen", [START_FEN, KIWIPETE, "4k3/8/8/8/8/5n2/3Q4/6K1 w - - 0 1"])
@pytest.mark.parametrize("level", [1, 2, 3])
def test_any_starved_search_still_returns_a_legal_move(
    monkeypatch: pytest.MonkeyPatch, fen: str, level: int
) -> None:
    legal = {m.uci() for m in Position.from_fen(fen).legal_moves()}
    plies, _, _ = search._LIMITS[level]
    for seconds, nodes in ((0.0, 10**6), *((60.0, n) for n in (0, 1, 2, 7, 50, 300))):
        monkeypatch.setitem(search._LIMITS, level, (plies, seconds, nodes))
        assert choose_move(fen, level) in legal
