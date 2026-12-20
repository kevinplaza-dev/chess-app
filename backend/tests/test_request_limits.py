import asyncio

import pytest
from starlette.types import Message, Receive, Scope, Send

from app.middleware import SecurityHeadersMiddleware


@pytest.mark.parametrize("advertised", [b"16385", b"9" * 5000, None])
async def test_rejects_large_auth_body_before_endpoint(advertised: bytes | None) -> None:
    reached_endpoint = False
    received_body = False
    sent: list[Message] = []

    async def application(scope: Scope, receive: Receive, send: Send) -> None:
        nonlocal reached_endpoint
        reached_endpoint = True

    async def receive() -> Message:
        nonlocal received_body
        received_body = True
        return {"type": "http.request", "body": b"x" * 16_385, "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    scope: Scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/register",
        "headers": [(b"content-length", advertised)] if advertised is not None else [],
    }
    await SecurityHeadersMiddleware(application)(scope, receive, send)
    assert not reached_endpoint
    assert received_body is (advertised is None)
    assert sent[0]["status"] == 413
    assert (b"cache-control", b"no-store") in sent[0]["headers"]


async def test_slow_auth_body_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.middleware.AUTH_BODY_TIMEOUT", 0.01)
    sent: list[Message] = []

    async def application(scope: Scope, receive: Receive, send: Send) -> None:
        pytest.fail("An incomplete request must not reach the endpoint")

    async def receive() -> Message:
        await asyncio.Event().wait()
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    scope: Scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/login",
        "headers": [],
    }
    await asyncio.wait_for(SecurityHeadersMiddleware(application)(scope, receive, send), timeout=1)
    assert sent[0]["status"] == 408


async def run_post(path: str, body: bytes, advertised: bool) -> tuple[bool, list[Message]]:
    reached = False
    sent: list[Message] = []

    async def application(scope: Scope, receive: Receive, send: Send) -> None:
        nonlocal reached
        reached = True
        assert (await receive())["body"] == body
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def receive() -> Message:
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    headers = [(b"content-length", str(len(body)).encode())] if advertised else []
    scope: Scope = {"type": "http", "method": "POST", "path": path, "headers": headers}
    await SecurityHeadersMiddleware(application, avatar_max_bytes=100_000)(scope, receive, send)
    return reached, sent


@pytest.mark.parametrize("advertised", [True, False])
async def test_avatar_upload_has_its_own_body_limit(advertised: bool) -> None:
    limit = 100_000 + 65_536
    reached, sent = await run_post("/api/v1/users/me/avatar", b"x" * limit, advertised)
    assert reached and sent[0]["status"] == 200
    reached, sent = await run_post("/api/v1/users/me/avatar", b"x" * (limit + 1), advertised)
    assert not reached and sent[0]["status"] == 413
    # The avatar allowance does not leak to other paths.
    reached, sent = await run_post("/api/v1/auth/register", b"x" * 16_385, advertised)
    assert not reached and sent[0]["status"] == 413


def test_avatar_upload_gets_a_longer_body_timeout() -> None:
    async def application(scope: Scope, receive: Receive, send: Send) -> None:
        pass

    middleware = SecurityHeadersMiddleware(application)
    assert middleware.body_rules("/api/v1/users/me/avatar") == (2_097_152 + 65_536, 30)
    assert middleware.body_rules("/api/v1/auth/login") == (16_384, 10)
    assert middleware.body_rules("/api/v1/history/import") == (524_288, 10)


async def respond(path: str, headers: list[tuple[bytes, bytes]]) -> list[tuple[bytes, bytes]]:
    sent: list[Message] = []

    async def application(scope: Scope, receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": list(headers)})
        await send({"type": "http.response.body", "body": b""})

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    scope: Scope = {"type": "http", "method": "GET", "path": path, "headers": []}
    await SecurityHeadersMiddleware(application)(scope, receive, send)
    return list(sent[0]["headers"])


async def test_api_responses_default_to_no_store() -> None:
    headers = await respond("/api/v1/auth/me", [])
    assert (b"cache-control", b"no-store") in headers
    assert (b"pragma", b"no-cache") in headers


async def test_route_cache_control_is_kept() -> None:
    immutable = b"public, max-age=31536000, immutable"
    headers = await respond("/api/v1/users/ada/avatar", [(b"cache-control", immutable)])
    assert [value for name, value in headers if name == b"cache-control"] == [immutable]
    assert not any(name == b"pragma" for name, _ in headers)
    assert (b"x-content-type-options", b"nosniff") in headers


async def test_non_api_responses_are_left_cacheable() -> None:
    headers = await respond("/assets/app.js", [])
    assert not any(name == b"cache-control" for name, _ in headers)


async def test_responses_cannot_be_framed_or_run_content() -> None:
    headers = await respond("/api/v1/auth/me", [])
    assert (b"x-frame-options", b"DENY") in headers
    assert (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'") in headers


async def test_route_content_security_policy_is_kept() -> None:
    policy = b"default-src 'none'; sandbox"
    headers = await respond("/api/v1/users/ada/avatar", [(b"content-security-policy", policy)])
    assert [value for name, value in headers if name == b"content-security-policy"] == [policy]


async def test_development_docs_keep_their_scripts() -> None:
    headers = await respond("/docs", [])
    assert not any(name == b"content-security-policy" for name, _ in headers)
