"""Avatar processing and storage.

Uploads are sniffed by magic bytes (the client's Content-Type and filename are never
read), checked for size before any pixel is decoded, and re-encoded to a 256x256 WebP
without metadata. Only the re-encoded bytes are ever stored or served.
"""

import hashlib
import io

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import User, UserAvatar
from app.services.security import utc_now

MAX_INPUT_BYTES = 2 * 1024 * 1024
# 2048 is plenty for a 256 px output and keeps a full RGBA decode near 80 MB.
MAX_SIDE = 2048
MAX_PIXELS = 2048 * 2048
# Camera, browser and mozjpeg progressive JPEGs use about 10-12 scans. Each extra scan makes
# libjpeg walk the whole coefficient buffer again, so a file of thousands of tiny scans costs
# minutes of CPU ("scan bomb"). Same idea as libjpeg-turbo's -maxscans.
MAX_JPEG_SCANS = 32
MIN_SIDE = 32
OUT_SIZE = 256
WEBP_QUALITY = 85

TOO_BIG = "Avatar images must be 2 MB or smaller."
UNSUPPORTED = "Use a PNG, JPEG, WebP or GIF image."
UNREADABLE = "That image could not be read."
TOO_MANY_PIXELS = "That image is too large in pixels (max 2048 x 2048)."
TOO_SMALL = "That image is too small (min 32 x 32)."

# Magic bytes -> Pillow format name. Anything else (SVG, HTML, PDF, BMP, TIFF...) is refused.
SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "PNG"),
    (b"\xff\xd8\xff", "JPEG"),
    (b"GIF87a", "GIF"),
    (b"GIF89a", "GIF"),
)


class AvatarError(Exception):
    status_code = 400

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class AvatarInvalid(AvatarError):
    """Corrupt, truncated, or with unacceptable pixel dimensions."""


class AvatarTooLarge(AvatarError):
    status_code = 413

    def __init__(self, message: str = TOO_BIG) -> None:
        super().__init__(message)


class AvatarUnsupported(AvatarError):
    status_code = 415

    def __init__(self, message: str = UNSUPPORTED) -> None:
        super().__init__(message)


def sniff_format(data: bytes) -> str:
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "WEBP"
    for signature, name in SIGNATURES:
        if data.startswith(signature):
            return name
    raise AvatarUnsupported()


def count_jpeg_scans(data: bytes, stop_after: int = MAX_JPEG_SCANS) -> int:
    """Count SOS (start of scan) segments, stopping once there are more than stop_after."""
    # Every real SOS is the bytes FF DA, so a raw count is an upper bound and nearly every
    # file takes this C-speed exit. Only metadata can make the raw count overshoot.
    upper_bound = data.count(b"\xff\xda")
    if upper_bound <= stop_after:
        return upper_bound
    # Walk the file like libjpeg's marker reader: skip each segment's declared payload and
    # look for the next marker in everything else. Entropy-coded scan data never holds a
    # marker, because an FF in it is always followed by 00 (stuffing) or D0-D7 (restart).
    scans, position, size = 0, 2, len(data)  # skip SOI
    while scans <= stop_after:
        position = data.find(b"\xff", position)
        if position == -1 or position + 1 >= size:
            break
        marker = data[position + 1]
        if marker == 0xFF:  # fill byte
            position += 1
        elif marker in (0x00, 0x01, 0xD8) or 0xD0 <= marker <= 0xD7:  # no length field
            position += 2
        elif marker == 0xD9:  # EOI: the decoder stops here
            break
        else:
            if marker == 0xDA:
                scans += 1
            # The 2-byte length after the marker counts itself but not the marker.
            position += 2 + int.from_bytes(data[position + 2 : position + 4], "big")
    return scans


def process_avatar(data: bytes, max_bytes: int = MAX_INPUT_BYTES) -> bytes:
    """Return a 256x256 WebP made from the first frame of a PNG, JPEG, WebP or GIF."""
    if not data:
        raise AvatarInvalid(UNREADABLE)
    if len(data) > max_bytes:
        raise AvatarTooLarge()
    image_format = sniff_format(data)
    if image_format == "JPEG" and count_jpeg_scans(data) > MAX_JPEG_SCANS:
        raise AvatarInvalid(UNREADABLE)
    try:
        # formats= pins Pillow to the sniffed decoder; no other plugin ever sees the bytes.
        with Image.open(io.BytesIO(data), formats=[image_format]) as source:
            # open() parses only the header, so this runs before any pixel is decoded.
            width, height = source.size
            if width > MAX_SIDE or height > MAX_SIDE or width * height > MAX_PIXELS:
                raise AvatarInvalid(TOO_MANY_PIXELS)
            if width < MIN_SIDE or height < MIN_SIDE:
                raise AvatarInvalid(TOO_SMALL)
            if image_format == "JPEG":
                source.draft("RGB", (OUT_SIZE * 2, OUT_SIZE * 2))  # cheap DCT downscale
            source.seek(0)  # animated GIF/WebP: the first frame only
            source.load()  # truncated data raises OSError here
            image = ImageOps.exif_transpose(source)  # apply orientation, drop the tag
            has_alpha = image.mode in ("RGBA", "LA", "PA") or (
                image.mode == "P" and "transparency" in image.info
            )
            image = image.convert("RGBA" if has_alpha else "RGB")
            image = ImageOps.fit(image, (OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)
            # A fresh image carries no info dict (EXIF, ICC, XMP, comments) to the encoder.
            clean = Image.new(image.mode, image.size)
            clean.paste(image)
            output = io.BytesIO()
            clean.save(output, "WEBP", quality=WEBP_QUALITY, method=4)
            return output.getvalue()
    except AvatarError:
        raise
    except Image.DecompressionBombError as exc:
        raise AvatarInvalid(TOO_MANY_PIXELS) from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError) as exc:
        raise AvatarInvalid(UNREADABLE) from exc


def avatar_key(webp: bytes) -> str:
    """Cache-busting version: the first 16 hex characters of the stored bytes' SHA-256."""
    return hashlib.sha256(webp).hexdigest()[:16]


async def lock_user(session: AsyncSession, user: User) -> User:
    """Lock the user's row and reload it, so concurrent uploads and deletes of one user
    run one after another and avatar_key always names the stored bytes."""
    statement = (
        select(User)
        .where(User.id == user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await session.execute(statement)).scalar_one()


async def save_avatar(session: AsyncSession, user: User, webp: bytes) -> User:
    """Upsert the avatar and its key; return the reloaded user. The caller owns the transaction."""
    user = await lock_user(session, user)
    now = utc_now()
    statement = (
        insert(UserAvatar)
        .values(user_id=user.id, content=webp, updated_at=now)
        .on_conflict_do_update(
            index_elements=[UserAvatar.user_id],
            set_={"content": webp, "content_type": "image/webp", "updated_at": now},
        )
    )
    await session.execute(statement)
    user.avatar_key = avatar_key(webp)  # flushed with the transaction's commit
    return user


async def delete_avatar(session: AsyncSession, user: User) -> User:
    """Remove the avatar, if any; return the reloaded user. The caller owns the transaction."""
    user = await lock_user(session, user)
    await session.execute(delete(UserAvatar).where(UserAvatar.user_id == user.id))
    user.avatar_key = None
    return user
