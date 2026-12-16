"""Player chat: validate, normalise and mask text before it is stored."""

import re
import unicodedata
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Game, GameKind, GameMessage, GameStatus
from app.services.notifications import notify_transaction

MAX_LENGTH = 200
MAX_COMBINING = 3
PER_GAME_LIMIT = 60
RECENT = 50
AFTER_GAME = timedelta(minutes=10)
REJECTED_CATEGORIES = {"Cc", "Cf", "Cs", "Co"}
MASKED_WORDS = frozenset(
    {"ass", "asshole", "bastard", "bitch", "cunt", "dick", "fuck", "fucking", "shit", "twat"}
)
WORD = re.compile(r"\w+")


def clean_text(raw: str) -> str:
    """Return trimmed NFC text with listed whole words masked; raise ValueError if unusable."""
    text = unicodedata.normalize("NFC", raw.strip())
    if not 1 <= len(text) <= MAX_LENGTH:
        raise ValueError(f"Messages must be 1 to {MAX_LENGTH} characters")
    run = 0
    for character in text:
        category = unicodedata.category(character)
        if category in REJECTED_CATEGORIES:
            raise ValueError("Message contains unsupported characters")
        run = run + 1 if category.startswith("M") else 0
        if run > MAX_COMBINING:
            raise ValueError("Message contains too many combining marks")

    def mask(match: re.Match[str]) -> str:
        word = match.group()
        folded = unicodedata.normalize("NFKC", word).casefold()
        return "*" * len(word) if folded in MASKED_WORDS else word

    return WORD.sub(mask, text)


async def post_message(
    session: AsyncSession, game: Game, user_id: UUID, request_id: UUID, raw: str, now: datetime
) -> None:
    """Caller holds the game write lock, which also orders message ids per game."""
    try:
        body = clean_text(raw)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    existing = await session.scalar(
        select(GameMessage).where(
            GameMessage.game_id == game.id, GameMessage.request_id == request_id
        )
    )
    if existing is not None:
        if existing.user_id != user_id or existing.body != body:
            raise HTTPException(409, "Request ID already used")
        return
    if game.kind != GameKind.MULTIPLAYER:
        raise HTTPException(403, "Chat is only available against another player")
    if game.status != GameStatus.ACTIVE and (
        game.ended_at is None or game.ended_at < now - AFTER_GAME
    ):
        raise HTTPException(409, "Chat has closed for this game")
    sent = await session.scalar(
        select(func.count())
        .select_from(GameMessage)
        .where(GameMessage.game_id == game.id, GameMessage.user_id == user_id)
    )
    if (sent or 0) >= PER_GAME_LIMIT:
        raise HTTPException(429, "Message limit reached for this game")
    session.add(
        GameMessage(
            game_id=game.id, user_id=user_id, request_id=request_id, body=body, created_at=now
        )
    )
    game.activity_version += 1
    await session.flush()
    await notify_transaction(session, game.id)


async def messages_after(session: AsyncSession, game: Game, after_id: int) -> list[dict[str, Any]]:
    """Newest messages with ids above after_id, oldest first, at most RECENT of them."""
    rows = (
        await session.scalars(
            select(GameMessage)
            .where(GameMessage.game_id == game.id, GameMessage.id > after_id)
            .order_by(GameMessage.id.desc())
            .limit(RECENT)
        )
    ).all()
    return [
        {
            "id": row.id,
            "color": "w" if row.user_id == game.white_user_id else "b",
            "text": row.body,
            "sent_at": row.created_at.isoformat(),
        }
        for row in reversed(rows)
    ]
