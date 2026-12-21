"""Deterministic metamorphic tests supplement the independent reference counts."""

from random import Random

import pytest

from app.chess import START_FEN, Game, Position

from .test_rules import mirror, mirror_uci


@pytest.mark.parametrize("seed", range(10))
def test_color_symmetry_and_reversible_play(seed: int) -> None:
    random = Random(seed)
    game = Game()
    for _ in range(60):
        if game.outcome() is not None:
            break
        before = game.position
        legal = before.legal_moves()
        assert len(legal) == len(set(legal))
        flipped = mirror(before)
        flipped.validate()
        assert {m.uci() for m in flipped.legal_moves()} == {mirror_uci(m.uci()) for m in legal}
        move = random.choice(legal)
        after = game.push(move)
        assert not after.is_check(before.turn)
        assert Position.from_fen(after.fen()) == after
        assert len(game.positions) == len(game.moves) + 1
        assert game.pop() == move
        assert game.position == before
        assert game.push(move) == after
    while game.moves:
        game.pop()
    assert game.position == Position.start()
    assert game.claimable_draws() == ()


@pytest.mark.parametrize(
    "fen",
    [
        START_FEN,
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    ],
)
def test_legality_shortcuts_match_playing_every_move_out(fen: str) -> None:
    """The generator skips the king-safety test for most moves; the slow way never does."""
    rng = Random(11)
    for _ in range(6):
        position = Position.from_fen(fen)
        for _ in range(60):
            slow = [
                move
                for move in position._pseudo_legal_moves()
                if not position._apply(move).is_check(position.turn)
            ]
            assert list(position.legal_moves()) == slow
            empty = position.board.count(".")
            forcing = [
                move
                for move in slow
                if move.promotion or position._apply(move).board.count(".") > empty
            ]
            assert list(position._iter_legal_moves(forcing=True)) == forcing
            if not slow:
                break
            position = position._apply(rng.choice(slow))
