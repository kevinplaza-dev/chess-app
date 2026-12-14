"""Bounded minimax for the computer opponent. All scores favor White when positive."""

import time
from dataclasses import dataclass

from .engine import ChessError, Move, Position

_MATE = 100_000
# Maximum plies, elapsed seconds, and visited positions across all iterations.
_LIMITS = {
    1: (1, 0.10, 1_000),
    2: (3, 0.45, 10_000),
    3: (5, 1.50, 50_000),
}
_MATERIAL = {"p": 100, "n": 320, "b": 330, "r": 500, "q": 900, "k": 20_000}


def _piece_value(piece: str, square: int) -> int:
    """Mirror Black's ranks so the same placement rules apply to both sides."""
    rank, file = divmod(square, 8)
    if piece.islower():
        rank = 7 - rank
    center = min(file, 7 - file) + min(rank, 7 - rank)
    # Encourage pawn advances and central minor pieces. Keep the king sheltered.
    bonus = {
        "p": 6 * rank + 3 * center,
        "n": 8 * center,
        "b": 4 * center,
        "r": 15 if rank == 6 else 0,
        "q": center,
        "k": -5 * center,
    }
    kind = piece.lower()
    return _MATERIAL[kind] + bonus[kind]


_VALUES = {
    piece: tuple(_piece_value(piece, square) for square in range(64)) for piece in "PNBRQKpnbrqk"
}


def evaluate(position: Position) -> int:
    """Static material and placement in centipawns, independent of whose turn it is."""
    score = 0
    for square, piece in enumerate(position.board):
        if piece != ".":
            value = _VALUES[piece][square]
            score += value if piece.isupper() else -value
    return score


def _ordered_moves(position: Position) -> list[Move]:
    def priority(move: Move) -> tuple[int, int, int]:
        piece = position.board[move.source]
        victim = position.board[move.target].lower()
        if piece.lower() == "p" and move.target == position.en_passant:
            victim = "p"
        # Most valuable victim, then least valuable attacker. Resolve ties
        # and order quiet moves by the moving piece's expected improvement.
        attacker = _MATERIAL[piece.lower()] if victim != "." else 0
        gain = _VALUES[piece][move.target] - _VALUES[piece][move.source]
        if move.promotion:
            gain += _MATERIAL[move.promotion] - _MATERIAL["p"]
        return _MATERIAL.get(victim, 0), -attacker, gain

    return sorted(position._iter_legal_moves(), key=priority, reverse=True)


class _LimitReached(Exception):
    """Discard the incomplete iteration, including any partial root score."""


@dataclass(slots=True)
class _Budget:
    deadline: float
    remaining: int

    def visit(self) -> None:
        if self.remaining <= 0 or time.monotonic() >= self.deadline:
            raise _LimitReached
        self.remaining -= 1


def _terminal_score(position: Position, ply: int, has_move: bool) -> int | None:
    # Mate takes precedence even on the 100th halfmove.
    if not has_move:
        if position.is_check():
            return ply - _MATE if position.turn == "w" else _MATE - ply
        return 0
    if position.halfmove_clock >= 100 or position.insufficient_material():
        return 0
    return None


def _minimax(
    position: Position,
    depth: int,
    ply: int,
    alpha: int,
    beta: int,
    prune: bool,
    budget: _Budget | None,
    moves: list[Move] | None = None,
) -> tuple[int, Move | None]:
    if budget is not None:
        budget.visit()
    if depth == 0:
        # One legal response is enough to rule out mate and stalemate.
        has_move = next(position._iter_legal_moves(), None) is not None
        terminal = _terminal_score(position, ply, has_move)
        return (evaluate(position) if terminal is None else terminal), None
    if moves is None:  # Iterative deepening can reuse the same root moves.
        moves = _ordered_moves(position)
    terminal = _terminal_score(position, ply, bool(moves))
    if terminal is not None:
        return terminal, None

    white = position.turn == "w"
    best = -_MATE if white else _MATE
    choice = None
    for move in moves:
        score, _ = _minimax(position._apply(move), depth - 1, ply + 1, alpha, beta, prune, budget)
        if (white and score > best) or (not white and score < best):
            best, choice = score, move
        if white:
            alpha = max(alpha, best)
        else:
            beta = min(beta, best)
        # Either player can already force an outcome at least as good elsewhere.
        if prune and alpha >= beta:
            break
    return best, choice


def search_value(position: Position, depth: int, *, prune: bool = True) -> int:
    """Exact fixed-depth minimax for offline analysis, without a time or node limit."""
    if type(depth) is not int or depth < 0:
        raise ChessError("Depth must be a nonnegative integer.")
    score, _ = _minimax(position, depth, 0, -_MATE, _MATE, prune, None)
    return score


def choose_move(fen: str, level: int) -> str | None:
    """Return a legal UCI move. The server adjudicates repetition using game history."""
    if type(level) is not int or level not in _LIMITS:
        raise ChessError("Level must be 1, 2 or 3.")
    plies, seconds, nodes = _LIMITS[level]
    budget = _Budget(time.monotonic() + seconds, nodes)
    position = Position.from_fen(fen)
    moves = _ordered_moves(position)
    if _terminal_score(position, 0, bool(moves)) is not None:
        return None

    choice = moves[0]
    for depth in range(1, plies + 1):
        try:
            score, move = _minimax(position, depth, 0, -_MATE, _MATE, True, budget, moves)
        except _LimitReached:
            break
        assert move is not None  # The root is nonterminal and depth is positive.
        choice = move
        if abs(score) >= _MATE - depth:
            break
    return choice.uci()
