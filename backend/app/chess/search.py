"""Bounded minimax for the computer opponent. All scores favor White when positive."""

import time
from dataclasses import dataclass, field

from .engine import ChessError, Color, Move, Position, opposite

_MATE = 100_000
# Maximum plies, elapsed seconds, and visited positions across all iterations.
_LIMITS = {
    1: (1, 0.10, 1_000),
    2: (3, 0.45, 10_000),
    3: (8, 1.50, 80_000),
}
# Only Hard looks past its last ply and remembers positions. Easy and Medium
# judge the board as it stands there, so they can be caught by a longer trade.
_HARD = 3
# Skip a capture that leaves the mover this far short even after taking the piece.
_MARGIN = 150
_EVEN_TRADE = 50  # A bishop for a knight is a fair trade, a rook for a knight is not.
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
# The same values by square, signed for White, so evaluate() is one lookup per square.
_SIGNED = tuple(
    {".": 0} | {p: v[square] if p.isupper() else -v[square] for p, v in _VALUES.items()}
    for square in range(64)
)


def evaluate(position: Position) -> int:
    """Static material and placement in centipawns, independent of whose turn it is."""
    return sum(map(dict.__getitem__, _SIGNED, position.board))


def _ordered_moves(
    position: Position,
    forcing: bool = False,
    best: Move | None = None,
    killer: Move | None = None,
) -> list[Move]:
    board = position.board

    def priority(move: Move) -> tuple[bool, int, int, bool, int]:
        piece = board[move.source]
        victim = board[move.target].lower()
        if move.target == position.en_passant and piece in "Pp":
            victim = "p"
        # Most valuable victim, then least valuable attacker. Resolve ties
        # and order quiet moves by the moving piece's expected improvement.
        attacker = _MATERIAL[piece.lower()] if victim != "." else 0
        gain = _VALUES[piece][move.target] - _VALUES[piece][move.source]
        if move.promotion:
            gain += _MATERIAL[move.promotion] - _MATERIAL["p"]
        # The engine shares generated moves, so identity is enough here.
        return move is best, _MATERIAL.get(victim, 0), -attacker, move is killer, gain

    return sorted(position._iter_legal_moves(forcing), key=priority, reverse=True)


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


_Key = tuple[tuple[str, ...], Color, str, int | None]
_EXACT, _AT_LEAST, _AT_MOST = range(3)
_TABLE_SIZE = 20_000  # About 15 MB when full; a slow server never gets near it.
# A stored score must not depend on the fifty-move clock, which is not in the key.
_CLOCK_SAFE = 80


@dataclass(slots=True)
class _Memory:
    """What one Hard search has learned; dropped when the move is chosen."""

    # Position -> depth searched, kind of bound, score and best move.
    table: dict[_Key, tuple[int, int, int, Move | None]] = field(default_factory=dict)
    # Ply -> the last quiet move that refuted a sibling position.
    killers: dict[int, Move] = field(default_factory=dict)


def _mate_shift(score: int, ply: int) -> int:
    """Convert a mate counted from the root into one counted from this node."""
    if abs(score) < _MATE - 1_000:
        return score
    return score + ply if score > 0 else score - ply


def _terminal_score(position: Position, ply: int, has_move: bool) -> int | None:
    # Mate takes precedence even on the 100th halfmove.
    if not has_move:
        if position.is_check():
            return ply - _MATE if position.turn == "w" else _MATE - ply
        return 0
    if position.halfmove_clock >= 100 or position.insufficient_material():
        return 0
    return None


def _hopeless(position: Position, move: Move, shortfall: int) -> bool:
    """A capture that cannot win the shortfall back, or gives a dear piece for a guarded one."""
    if move.promotion:
        return False
    board = position.board
    # En passant lands on an empty square.
    victim = _MATERIAL.get(board[move.target].lower(), _MATERIAL["p"])
    if victim + _MARGIN <= shortfall:
        return True
    attacker = _MATERIAL[board[move.source].lower()]
    return attacker > victim + _EVEN_TRADE and position.attacked(
        move.target, opposite(position.turn)
    )


def _quiesce(position: Position, ply: int, alpha: int, beta: int, budget: _Budget) -> int:
    """Play out captures and promotions, so no score is taken in the middle of a trade."""
    budget.visit()
    in_check = position.is_check()
    # One legal response is enough to rule out mate and stalemate.
    has_move = next(position._iter_legal_moves(), None) is not None
    terminal = _terminal_score(position, ply, has_move)
    if terminal is not None:
        return terminal
    white = position.turn == "w"
    if in_check:
        # Doing nothing is not an option, so try every escape and not only captures.
        best = -_MATE if white else _MATE
    else:
        # Captures are optional: assume a quiet move holds the present balance.
        best = evaluate(position)
        if white:
            alpha = max(alpha, best)
        else:
            beta = min(beta, best)
        if alpha >= beta:
            return best
    standing = best
    for move in _ordered_moves(position, forcing=not in_check):
        shortfall = alpha - standing if white else standing - beta
        if not in_check and _hopeless(position, move, shortfall):
            continue
        score = _quiesce(position._apply(move), ply + 1, alpha, beta, budget)
        if white:
            best = max(best, score)
            alpha = max(alpha, best)
        else:
            best = min(best, score)
            beta = min(beta, best)
        if alpha >= beta:
            break
    return best


def _minimax(
    position: Position,
    depth: int,
    ply: int,
    alpha: int,
    beta: int,
    budget: _Budget | None,
    memory: _Memory | None = None,
) -> tuple[int, Move | None]:
    if depth == 0 and budget is not None and memory is not None:
        return _quiesce(position, ply, alpha, beta, budget), None
    if budget is not None:
        budget.visit()
    if depth == 0:
        # One legal response is enough to rule out mate and stalemate.
        has_move = next(position._iter_legal_moves(), None) is not None
        terminal = _terminal_score(position, ply, has_move)
        return (evaluate(position) if terminal is None else terminal), None

    known = killer = key = None
    if memory is not None:
        killer = memory.killers.get(ply)
        if position.halfmove_clock < _CLOCK_SAFE:
            key = (position.board, position.turn, position.castling, position.en_passant)
            entry = memory.table.get(key)
            if entry is not None:
                searched, bound, score, known = entry
                score = _mate_shift(score, -ply)
                if (
                    ply > 0  # The root needs a move, not only a score.
                    and searched >= depth
                    and (
                        bound == _EXACT
                        or (bound == _AT_LEAST and score >= beta)
                        or (bound == _AT_MOST and score <= alpha)
                    )
                ):
                    return score, known
    moves = _ordered_moves(position, best=known, killer=killer)
    terminal = _terminal_score(position, ply, bool(moves))
    if terminal is not None:
        return terminal, None

    white = position.turn == "w"
    window = alpha, beta
    best = -_MATE if white else _MATE
    choice = None
    for move in moves:
        score, _ = _minimax(position._apply(move), depth - 1, ply + 1, alpha, beta, budget, memory)
        if (white and score > best) or (not white and score < best):
            best, choice = score, move
        if white:
            alpha = max(alpha, best)
        else:
            beta = min(beta, best)
        # Either player can already force an outcome at least as good elsewhere.
        if alpha >= beta:
            if memory is not None and position.board[move.target] == ".":
                memory.killers[ply] = move
            break
    if memory is not None and key is not None:
        # After a cutoff the unseen moves could only push the score further out.
        bound = _AT_MOST if best <= window[0] else _AT_LEAST if best >= window[1] else _EXACT
        if key in memory.table or len(memory.table) < _TABLE_SIZE:
            memory.table[key] = depth, bound, _mate_shift(best, ply), choice
    return best, choice


def search_value(position: Position, depth: int) -> int:
    """Exact fixed-depth minimax for offline analysis, without a time or node limit."""
    if type(depth) is not int or depth < 0:
        raise ChessError("Depth must be a nonnegative integer.")
    score, _ = _minimax(position, depth, 0, -_MATE, _MATE, None)
    return score


def choose_move(fen: str, level: int) -> str | None:
    """Return a legal UCI move. The server adjudicates repetition using game history."""
    if type(level) is not int or level not in _LIMITS:
        raise ChessError("Level must be 1, 2 or 3.")
    plies, seconds, nodes = _LIMITS[level]
    started = time.monotonic()
    budget = _Budget(started + seconds, nodes)
    memory = _Memory() if level == _HARD else None
    position = Position.from_fen(fen)
    moves = _ordered_moves(position)
    if _terminal_score(position, 0, bool(moves)) is not None:
        return None

    choice = moves[0]
    for depth in range(1, plies + 1):
        try:
            score, move = _minimax(position, depth, 0, -_MATE, _MATE, budget, memory)
        except _LimitReached:
            break
        assert move is not None  # The root is nonterminal and depth is positive.
        choice = move
        if abs(score) >= _MATE - depth:
            break
        # Another ply costs several times all the earlier ones together. Past half
        # time it would almost never finish, so give the CPU back instead.
        if time.monotonic() - started >= seconds / 2:
            break
    return choice.uci()
