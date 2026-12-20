import hashlib
import io

from fastapi.testclient import TestClient
from PIL import Image

from app.api.avatars import AVATAR_READS_PER_MINUTE, AVATAR_REMOVALS_PER_HOUR
from tests.integration.helpers import bearer, execute, player

UPLOAD = "/api/v1/users/me/avatar"


def image(
    colour: str = "red", image_format: str = "PNG", size: tuple[int, int] = (64, 64)
) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, colour).save(buffer, image_format)
    return buffer.getvalue()


def upload(
    client: TestClient,
    token: str,
    data: bytes,
    filename: str = "avatar.png",
    content_type: str = "image/png",
) -> tuple[int, dict[str, object]]:
    response = client.post(
        UPLOAD, headers=bearer(token), files={"file": (filename, data, content_type)}
    )
    return response.status_code, response.json()


def avatar_url(name: str) -> str:
    return f"/api/v1/users/{name}/avatar"


def test_upload_replace_serve_and_delete(auth_client: TestClient) -> None:
    token = player(auth_client, "ava")
    assert auth_client.get(avatar_url("ava")).status_code == 404

    status, user = upload(auth_client, token, image("red"))
    assert status == 200, user
    first_key = user["avatar_key"]
    assert isinstance(first_key, str) and len(first_key) == 16
    assert user["username"] == "ava" and len(user["ratings"]) == 3  # type: ignore[arg-type]
    assert execute("SELECT avatar_key FROM users WHERE username='ava'") == [(first_key,)]
    me = auth_client.get("/api/v1/auth/me", headers=bearer(token)).json()
    assert me["avatar_key"] == first_key

    served = auth_client.get(avatar_url("ava"), params={"v": first_key})
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/webp"
    # private: only the viewer's own browser keeps it; no CDN or proxy may store a copy
    # that would outlive the user's removal of the picture.
    assert served.headers["cache-control"] == "private, max-age=31536000, immutable"
    assert "pragma" not in served.headers
    assert served.headers["etag"] == f'"{first_key}"'
    assert served.headers["x-content-type-options"] == "nosniff"
    assert served.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert served.headers["content-disposition"] == 'inline; filename="avatar.webp"'
    assert hashlib.sha256(served.content).hexdigest()[:16] == first_key
    stored = Image.open(io.BytesIO(served.content))
    assert stored.format == "WEBP" and stored.size == (256, 256)

    for params in ({}, {"v": "0000000000000000"}):
        revalidate = auth_client.get(avatar_url("ava"), params=params)
        assert revalidate.status_code == 200
        assert revalidate.headers["cache-control"] == "private, no-cache"
    not_modified = auth_client.get(avatar_url("ava"), headers={"If-None-Match": f'"{first_key}"'})
    assert not_modified.status_code == 304 and not_modified.content == b""
    assert not_modified.headers["etag"] == f'"{first_key}"'
    assert (
        auth_client.get(avatar_url("ava"), headers={"If-None-Match": '"stale"'}).status_code == 200
    )

    # Replacing upserts the one row and changes the key.
    status, user = upload(auth_client, token, image("blue", "JPEG"), "a.jpg", "image/jpeg")
    assert status == 200
    second_key = user["avatar_key"]
    assert second_key != first_key
    assert execute("SELECT count(*) FROM user_avatars") == [(1,)]
    assert stored_key_matches("ava")
    assert (
        auth_client.get(avatar_url("ava"), params={"v": first_key}).headers["cache-control"]
        == "private, no-cache"
    )
    assert (
        auth_client.get(avatar_url("ava"), headers={"If-None-Match": f'"{first_key}"'}).status_code
        == 200
    )

    removed = auth_client.delete(UPLOAD, headers=bearer(token))
    assert removed.status_code == 200 and removed.json()["avatar_key"] is None
    assert execute("SELECT count(*), bool_and(avatar_key IS NULL) FROM users") == [(1, True)]
    assert execute("SELECT count(*) FROM user_avatars") == [(0,)]
    for params in ({}, {"v": first_key}, {"v": second_key}):
        missing = auth_client.get(avatar_url("ava"), params=params)
        assert missing.status_code == 404
        assert missing.headers["cache-control"] == "no-store"
    # Idempotent.
    assert auth_client.delete(UPLOAD, headers=bearer(token)).status_code == 200


def stored_key_matches(name: str) -> bool:
    """users.avatar_key names exactly the stored bytes."""
    [(key, content)] = execute(
        "SELECT u.avatar_key, a.content FROM users u JOIN user_avatars a ON a.user_id = u.id "
        "WHERE u.username = :name",
        name=name,
    )
    return bool(key == hashlib.sha256(bytes(content)).hexdigest()[:16])


def test_requires_authentication(auth_client: TestClient) -> None:
    files = {"file": ("a.png", image(), "image/png")}
    assert auth_client.post(UPLOAD, files=files).status_code == 401
    assert auth_client.delete(UPLOAD).status_code == 401


def test_body_is_not_parsed_before_authentication(auth_client: TestClient) -> None:
    # A malformed multipart body would be a 400 if it were parsed; auth comes first.
    malformed = {"Content-Type": "multipart/form-data; boundary=x"}
    body = b"--x\r\nContent-Disposition: form-data\r\n\r\nnot closed"
    response = auth_client.post(UPLOAD, headers=malformed, content=body)
    assert response.status_code == 401
    response = auth_client.post(
        UPLOAD, headers={**malformed, "Authorization": "Bearer junk"}, content=body
    )
    assert response.status_code == 401
    # Signed in, the same body is parsed and refused.
    token = player(auth_client, "parsed")
    response = auth_client.post(UPLOAD, headers={**malformed, **bearer(token)}, content=body)
    assert response.status_code == 400


def test_only_one_file_part_is_accepted(auth_client: TestClient) -> None:
    token = player(auth_client, "greedy")
    files = [("file", ("a.png", image(), "image/png")), ("file", ("b.png", image(), "image/png"))]
    response = auth_client.post(UPLOAD, headers=bearer(token), files=files)
    assert response.status_code == 400


def test_client_type_and_filename_are_ignored(auth_client: TestClient) -> None:
    token = player(auth_client, "liar")
    status, _ = upload(auth_client, token, image(), "x.svg", "image/svg+xml")
    assert status == 200
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    status, body = upload(auth_client, token, svg, "x.png", "image/png")
    assert status == 415 and body == {"detail": "Use a PNG, JPEG, WebP or GIF image."}


def jpeg_scan_bomb() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (512, 512), "red").save(buffer, "JPEG", progressive=True)
    data = buffer.getvalue()
    last_scan = data[data.rindex(b"\xff\xda") : -2]
    return data[:-2] + last_scan * 100 + b"\xff\xd9"


def test_rejections_keep_the_previous_avatar(auth_client: TestClient) -> None:
    token = player(auth_client, "picky")
    status, user = upload(auth_client, token, image())
    assert status == 200
    key = user["avatar_key"]
    cases = [
        (b"", 400, "That image could not be read."),
        (b"\x89PNG\r\n\x1a\n<html></html>", 400, "That image could not be read."),
        (image(size=(16, 16)), 400, "That image is too small (min 32 x 32)."),
        (image(size=(2100, 40)), 400, "That image is too large in pixels (max 2048 x 2048)."),
        (jpeg_scan_bomb(), 400, "That image could not be read."),
        (b"%PDF-1.7\n", 415, "Use a PNG, JPEG, WebP or GIF image."),
        (image() + b"\0" * 2_097_152, 413, "Avatar images must be 2 MB or smaller."),
    ]
    for data, expected, detail in cases:
        assert upload(auth_client, token, data) == (expected, {"detail": detail})
    assert execute("SELECT avatar_key FROM users WHERE username='picky'") == [(key,)]


def test_body_over_the_path_limit_is_refused_by_the_middleware(auth_client: TestClient) -> None:
    token = player(auth_client, "bulky")
    status, body = upload(auth_client, token, b"\0" * (3 * 1024 * 1024))
    assert status == 413 and body == {"detail": "Request body is too large"}


def test_missing_file_field_is_400(auth_client: TestClient) -> None:
    token = player(auth_client, "empty")
    for data in ({"other": "x"}, {"file": "not a file"}, {}):
        response = auth_client.post(UPLOAD, headers=bearer(token), data=data)
        assert response.status_code == 400
        assert response.json() == {"detail": "Choose an image to upload."}


def test_upload_rate_limit(auth_client: TestClient) -> None:
    token = player(auth_client, "spammy")
    for _ in range(10):
        assert upload(auth_client, token, image(size=(32, 32)))[0] == 200
    response = auth_client.post(
        UPLOAD, headers=bearer(token), files={"file": ("a.png", image(), "image/png")}
    )
    assert response.status_code == 429
    assert int(response.headers["retry-after"]) > 0
    # The limit is per user.
    other = player(auth_client, "calm")
    assert upload(auth_client, other, image())[0] == 200


def test_inactive_or_unknown_users_have_no_avatar(auth_client: TestClient) -> None:
    token = player(auth_client, "gone")
    assert upload(auth_client, token, image())[0] == 200
    assert auth_client.get(avatar_url("gone")).status_code == 200
    execute("UPDATE users SET is_active = false WHERE username = 'gone'")
    assert auth_client.get(avatar_url("gone")).status_code == 404
    assert auth_client.get(avatar_url("nobody")).status_code == 404
    assert auth_client.get(avatar_url("GONE")).status_code == 404


def test_deleting_a_user_cascades_to_the_avatar(auth_client: TestClient) -> None:
    token = player(auth_client, "leaver")
    assert upload(auth_client, token, image())[0] == 200
    execute("DELETE FROM user_ratings")  # RESTRICT; sessions and the avatar cascade
    execute("DELETE FROM users WHERE username = 'leaver'")
    assert execute("SELECT count(*) FROM user_avatars") == [(0,)]


def test_removing_without_an_avatar_is_a_no_op(auth_client: TestClient) -> None:
    token = player(auth_client, "bare")
    for _ in range(2):
        removed = auth_client.delete(UPLOAD, headers=bearer(token))
        assert removed.status_code == 200 and removed.json()["avatar_key"] is None
    assert execute("SELECT count(*) FROM user_avatars") == [(0,)]


def test_validators_are_ignored_after_removal(auth_client: TestClient) -> None:
    token = player(auth_client, "flicker")
    status, user = upload(auth_client, token, image())
    assert status == 200
    assert auth_client.delete(UPLOAD, headers=bearer(token)).status_code == 200
    for headers in ({"If-None-Match": f'"{user["avatar_key"]}"'}, {"If-None-Match": "*"}):
        assert auth_client.get(avatar_url("flicker"), headers=headers).status_code == 404


def test_rejected_uploads_count_toward_the_limit(auth_client: TestClient) -> None:
    token = player(auth_client, "clumsy")
    for _ in range(10):
        assert upload(auth_client, token, b"%PDF-1.7\n")[0] == 415
    assert upload(auth_client, token, image())[0] == 429


def test_removal_rate_limit(auth_client: TestClient) -> None:
    token = player(auth_client, "eraser")
    # Removal has its own budget, so a spent upload budget never blocks removing a picture.
    for _ in range(10):
        assert upload(auth_client, token, image(size=(32, 32)))[0] == 200
    for _ in range(AVATAR_REMOVALS_PER_HOUR):
        assert auth_client.delete(UPLOAD, headers=bearer(token)).status_code == 200
    response = auth_client.delete(UPLOAD, headers=bearer(token))
    assert response.status_code == 429 and int(response.headers["retry-after"]) > 0
    other = player(auth_client, "tidy")
    assert auth_client.delete(UPLOAD, headers=bearer(other)).status_code == 200


def test_download_rate_limit_per_address(auth_client: TestClient) -> None:
    token = player(auth_client, "famous")
    status, user = upload(auth_client, token, image())
    assert status == 200
    validator = {"If-None-Match": f'"{user["avatar_key"]}"'}
    for index in range(AVATAR_READS_PER_MINUTE):
        # 200, 304 and 404 answers all spend the budget.
        name, headers = ("nobody", {}) if index % 3 == 0 else ("famous", validator)
        assert auth_client.get(avatar_url(name), headers=headers).status_code in (304, 404)
    response = auth_client.get(avatar_url("famous"))
    assert response.status_code == 429 and int(response.headers["retry-after"]) > 0
    assert response.headers["cache-control"] == "no-store"
    # Its own budget: profile and leaderboard reads are unaffected.
    assert auth_client.get("/api/v1/leaderboard").status_code == 200
