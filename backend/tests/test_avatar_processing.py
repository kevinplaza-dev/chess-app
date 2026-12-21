"""process_avatar against hostile and unusual inputs. Every fixture is generated here."""

import io
import struct
import time
import zlib
from unittest.mock import Mock

import pytest
from PIL import Image, ImageCms

from app.services.avatars import (
    MAX_INPUT_BYTES,
    MAX_JPEG_SCANS,
    TOO_MANY_PIXELS,
    TOO_SMALL,
    UNREADABLE,
    AvatarError,
    AvatarInvalid,
    AvatarTooLarge,
    AvatarUnsupported,
    avatar_key,
    count_jpeg_scans,
    process_avatar,
)


def encode(image: Image.Image, image_format: str, **options: object) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, image_format, **options)
    return buffer.getvalue()


def processed(data: bytes) -> tuple[bytes, Image.Image]:
    result = process_avatar(data)
    image = Image.open(io.BytesIO(result))
    image.load()
    assert image.format == "WEBP" and image.size == (256, 256)
    return result, image


def chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png_header_only(width: int, height: int) -> bytes:
    """A valid PNG signature and IHDR claiming width x height, with almost no pixel data."""
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(b"\0"))
        + chunk(b"IEND", b"")
    )


def rejected(data: bytes, kind: type[AvatarError], status: int) -> AvatarError:
    with pytest.raises(kind) as caught:
        process_avatar(data)
    assert caught.value.status_code == status
    return caught.value


@pytest.mark.parametrize("image_format", ["PNG", "JPEG", "WEBP", "GIF"])
def test_supported_formats_become_square_webp(image_format: str) -> None:
    result, _ = processed(encode(Image.new("RGB", (640, 480), "red"), image_format))
    assert result[:4] == b"RIFF" and result[8:12] == b"WEBP"


def test_key_is_sixteen_hex_characters_of_the_output() -> None:
    result = process_avatar(encode(Image.new("RGB", (64, 64), "red"), "PNG"))
    key = avatar_key(result)
    assert len(key) == 16 and int(key, 16) >= 0
    assert process_avatar(encode(Image.new("RGB", (64, 64), "red"), "PNG")) == result


def test_zero_bytes_is_unreadable() -> None:
    assert rejected(b"", AvatarInvalid, 400).message == UNREADABLE


def test_oversized_file_is_413() -> None:
    data = encode(Image.new("RGB", (64, 64)), "PNG") + b"\0" * MAX_INPUT_BYTES
    rejected(data, AvatarTooLarge, 413)
    # The limit is configurable from settings.
    with pytest.raises(AvatarTooLarge):
        process_avatar(encode(Image.new("RGB", (64, 64)), "PNG"), max_bytes=10)


@pytest.mark.parametrize(
    "data",
    [
        b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        b'<?xml version="1.0"?><svg/>',
        b"<html><script>alert(1)</script></html>",
        b"%PDF-1.7\n",
        b"RIFF\0\0\0\0WAVEfmt ",
        encode(Image.new("RGB", (64, 64)), "BMP"),
        encode(Image.new("RGB", (64, 64)), "TIFF"),
    ],
    ids=["svg-script", "svg-xml", "html", "pdf", "riff-wave", "bmp", "tiff"],
)
def test_other_types_are_unsupported(data: bytes) -> None:
    rejected(data, AvatarUnsupported, 415)


def test_html_behind_png_magic_is_unreadable() -> None:
    error = rejected(b"\x89PNG\r\n\x1a\n<html><script>alert(1)</script></html>", AvatarInvalid, 400)
    assert error.message == UNREADABLE


def test_png_with_trailing_html_is_reencoded_without_it() -> None:
    data = encode(Image.new("RGB", (64, 64), "blue"), "PNG") + b"<script>alert(1)</script>"
    result, _ = processed(data)
    assert b"<script" not in result


def test_jpeg_with_html_comment_is_reencoded_without_it() -> None:
    data = encode(Image.new("RGB", (64, 64)), "JPEG", comment=b"<script>alert(1)</script>")
    result, _ = processed(data)
    assert b"script" not in result


@pytest.mark.parametrize("image_format", ["PNG", "JPEG", "GIF", "WEBP"])
def test_truncated_images_are_unreadable(image_format: str) -> None:
    noise = Image.effect_noise((512, 512), 64).convert("RGB")
    data = encode(noise, image_format)
    rejected(data[: len(data) // 2], AvatarInvalid, 400)


@pytest.mark.parametrize(
    "width,height",
    [
        (5000, 10),
        (2049, 2048),
        (2048, 2049),
        (2000, 2100),
        (100_000, 100_000),
        (2**31 - 1, 2**31 - 1),
    ],
)
def test_huge_dimensions_are_refused_before_decoding(width: int, height: int) -> None:
    data = png_header_only(width, height)
    assert len(data) < 100
    assert rejected(data, AvatarInvalid, 400).message == TOO_MANY_PIXELS


def test_gif_logical_screen_bomb() -> None:
    data = encode(Image.new("P", (40, 40)), "GIF")
    data = data[:6] + struct.pack("<HH", 65535, 65535) + data[10:]
    assert rejected(data, AvatarInvalid, 400).message == TOO_MANY_PIXELS


def test_largest_allowed_dimensions_pass_the_check() -> None:
    # 2048 x 2048 is allowed; the tiny file then fails as corrupt, not as too large.
    assert rejected(png_header_only(2048, 2048), AvatarInvalid, 400).message == UNREADABLE


@pytest.mark.parametrize("size", [(1, 1), (31, 300), (300, 31)])
def test_tiny_images_are_refused(size: tuple[int, int]) -> None:
    data = encode(Image.new("RGB", size), "PNG")
    assert rejected(data, AvatarInvalid, 400).message == TOO_SMALL


def test_smallest_allowed_image_is_upscaled() -> None:
    processed(encode(Image.new("RGB", (32, 32), "red"), "PNG"))


def test_cmyk_jpeg_becomes_rgb() -> None:
    _, image = processed(encode(Image.new("CMYK", (300, 300), (0, 255, 255, 0)), "JPEG"))
    assert image.mode == "RGB"


def test_16_bit_greyscale_png() -> None:
    _, image = processed(encode(Image.new("I;16", (300, 300), 40000), "PNG"))
    assert image.mode == "RGB"


def test_16_bit_rgb_png_keeps_colour() -> None:
    width, height = 300, 200
    rows = b"".join(b"\0" + b"\xff\xff\x00\x00\x00\x00" * width for _ in range(height))
    data = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 16, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )
    _, image = processed(data)
    assert image.convert("RGB").getpixel((5, 5))[0] > 200


def test_palette_transparency_is_kept() -> None:
    palette = Image.new("P", (300, 300), 0)
    palette.putpalette([255, 0, 0, 0, 255, 0] * 128)
    _, image = processed(encode(palette, "PNG", transparency=0))
    assert image.mode == "RGBA" and image.getpixel((0, 0))[3] == 0


def test_greyscale_alpha_becomes_rgba() -> None:
    _, image = processed(encode(Image.new("LA", (300, 300), (128, 0)), "PNG"))
    assert image.mode == "RGBA"


def test_non_square_is_centre_cropped() -> None:
    wide = Image.new("RGB", (600, 200), "blue")
    wide.paste((255, 0, 0), (200, 0, 400, 200))  # red centre third
    _, image = processed(encode(wide, "PNG"))
    for x in (5, 128, 250):
        red, green, blue = image.convert("RGB").getpixel((x, 128))
        assert red > 200 and blue < 60


def test_exif_orientation_applied_and_metadata_stripped() -> None:
    source = Image.new("RGB", (400, 200), "white")
    source.paste((255, 0, 0), (0, 0, 200, 200))  # left half red
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees clockwise for display
    exif[0x010F] = "EvilCam"
    exif[0x8825] = {2: (51.0, 30.0, 0.0)}  # GPS latitude
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    data = encode(source, "JPEG", exif=exif.tobytes(), icc_profile=icc, quality=95)
    result, image = processed(data)
    red, green, _ = image.convert("RGB").getpixel((128, 20))
    assert red > 200 and green < 60  # red ends up on top
    assert image.convert("RGB").getpixel((128, 236))[1] > 200
    assert not image.info.get("exif") and not image.info.get("icc_profile")
    assert not image.info.get("xmp")
    for marker in (b"EXIF", b"ICCP", b"XMP ", b"EvilCam"):
        assert marker not in result


def test_webp_metadata_stripped() -> None:
    exif = Image.Exif()
    exif[0x010F] = "EvilCam"
    result, _ = processed(encode(Image.new("RGB", (300, 300)), "WEBP", exif=exif.tobytes()))
    assert b"EvilCam" not in result and b"EXIF" not in result


@pytest.mark.parametrize("image_format", ["GIF", "WEBP"])
def test_animations_keep_only_the_first_frame(image_format: str) -> None:
    frames = [Image.new("RGB", (300, 300), colour) for colour in ("red", "lime", "blue")]
    buffer = io.BytesIO()
    frames[0].save(
        buffer, image_format, save_all=True, append_images=frames[1:], duration=100, loop=0
    )
    result, image = processed(buffer.getvalue())
    assert getattr(image, "n_frames", 1) == 1 and b"ANMF" not in result
    red, green, _ = image.convert("RGB").getpixel((128, 128))
    assert red > 200 and green < 60


def test_noisy_photo_output_stays_small() -> None:
    noise = Image.effect_noise((1500, 1500), 100).convert("RGB")
    result, _ = processed(encode(noise, "JPEG", quality=80))
    assert len(result) < 60_000, len(result)


def progressive_jpeg(size: tuple[int, int] = (64, 64)) -> bytes:
    gradient = Image.linear_gradient("L").resize(size).convert("RGB")
    return encode(gradient, "JPEG", progressive=True)


def with_extra_scans(data: bytes, extra: int) -> bytes:
    """Repeat the last scan of a progressive JPEG, the way a "scan bomb" is built."""
    assert data.endswith(b"\xff\xd9")
    last_scan = data[data.rindex(b"\xff\xda") : -2]
    return data[:-2] + last_scan * extra + b"\xff\xd9"


def test_normal_progressive_jpeg_still_works() -> None:
    data = progressive_jpeg((600, 400))
    assert 5 <= count_jpeg_scans(data) <= 12
    processed(data)


def test_scan_limit_boundary() -> None:
    data = progressive_jpeg()
    base = count_jpeg_scans(data)
    at_limit = with_extra_scans(data, MAX_JPEG_SCANS - base)
    assert count_jpeg_scans(at_limit) == MAX_JPEG_SCANS
    processed(at_limit)
    over = with_extra_scans(data, MAX_JPEG_SCANS - base + 1)
    assert rejected(over, AvatarInvalid, 400).message == UNREADABLE


def test_jpeg_scan_bomb_is_refused_before_decoding(monkeypatch: pytest.MonkeyPatch) -> None:
    # Without the limit this file takes about a second to decode; real bombs take minutes.
    bomb = with_extra_scans(progressive_jpeg((2048, 2048)), 300)
    opened = Mock(wraps=Image.open)
    monkeypatch.setattr(Image, "open", opened)
    assert rejected(bomb, AvatarInvalid, 400).message == UNREADABLE
    opened.assert_not_called()


def test_scan_count_resyncs_after_junk_like_libjpeg() -> None:
    # libjpeg skips stray bytes between segments, so the counter must too.
    bomb = with_extra_scans(progressive_jpeg(), 50)
    junk = bomb[:2] + b"junk" + bomb[2:]
    assert count_jpeg_scans(junk) > MAX_JPEG_SCANS


def test_scan_markers_inside_metadata_are_not_counted() -> None:
    data = encode(Image.new("RGB", (64, 64), "red"), "JPEG", comment=b"\xff\xda" * 100)
    assert data.count(b"\xff\xda") > MAX_JPEG_SCANS
    assert count_jpeg_scans(data) == 1
    processed(data)


def test_transparent_noise_encodes_quickly_and_small() -> None:
    noise = Image.effect_noise((256, 256), 100).convert("L")
    rgba = Image.merge("RGBA", (noise, noise.rotate(90), noise.rotate(180), noise.rotate(270)))
    started = time.perf_counter()
    result, image = processed(encode(rgba, "PNG"))
    assert time.perf_counter() - started < 2
    assert image.mode == "RGBA" and len(result) < 262_144, len(result)
