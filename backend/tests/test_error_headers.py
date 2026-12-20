"""Security headers on error responses when the API is reached directly, without nginx."""

from collections.abc import Mapping
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.main import create_app
from tests.helpers import ORIGIN, make_settings

PRODUCTION_ORIGIN = "https://chess.example"
PRODUCTION = {
    "app_env": "production",
    "bcrypt_rounds": 12,
    "cors_origins": [PRODUCTION_ORIGIN],
    "jwt_secret": SecretStr("a-production-shaped-signing-key-for-this-header-check-0123456789"),
}

API_HEADERS = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "cache-control": "no-store",
    "pragma": "no-cache",
}
SITE_HEADERS = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
}


def failing_app(**settings: Any) -> FastAPI:
    application = create_app(make_settings(**settings))

    @application.get("/api/v1/test-only/boom")
    async def api_boom() -> None:
        raise RuntimeError("secret detail that must not leak")

    @application.get("/test-only/boom")
    async def site_boom() -> None:
        raise RuntimeError("secret detail that must not leak")

    @application.get("/api/v1/test-only/number")
    async def number(value: int) -> int:
        return value

    return application


def assert_headers(response_headers: Mapping[str, str], expected: dict[str, str]) -> None:
    for name, value in expected.items():
        assert response_headers[name] == value, name


@pytest.mark.parametrize(("settings", "origin"), [({}, ORIGIN), (PRODUCTION, PRODUCTION_ORIGIN)])
def test_unhandled_exception_500_keeps_api_security_headers(
    settings: dict[str, Any], origin: str
) -> None:
    client = TestClient(failing_app(**settings), raise_server_exceptions=False)
    response = client.get("/api/v1/test-only/boom", headers={"Origin": origin})
    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert response.headers["content-type"].startswith("text/plain")
    assert "secret detail" not in response.text
    assert "Traceback" not in response.text
    assert_headers(response.headers, API_HEADERS)
    # Unchanged behaviour: the 500 is answered outside CORS, so a cross-origin page
    # cannot read it (nginx serves the app same-origin in production).
    assert "access-control-allow-origin" not in response.headers


def test_unhandled_exception_500_outside_api_keeps_site_headers() -> None:
    client = TestClient(failing_app(), raise_server_exceptions=False)
    response = client.get("/test-only/boom")
    assert response.status_code == 500
    assert_headers(response.headers, SITE_HEADERS)
    assert "content-security-policy" not in response.headers
    assert "cache-control" not in response.headers


def test_unhandled_exception_is_still_raised_to_the_server() -> None:
    # The server (uvicorn) logs the exception only if it propagates.
    client = TestClient(failing_app())
    with pytest.raises(RuntimeError, match="secret detail"):
        client.get("/api/v1/test-only/boom")


@pytest.mark.parametrize(
    ("method", "path", "kwargs", "status"),
    [
        ("GET", "/api/v1/no-such-route", {}, 404),
        ("DELETE", "/api/v1/board/position", {}, 405),
        ("GET", "/api/v1/test-only/number?value=x", {}, 422),
        ("POST", "/api/v1/board/position", {"content": b"x" * 16_385}, 413),
    ],
)
def test_handled_error_responses_keep_api_security_headers(
    method: str, path: str, kwargs: dict[str, object], status: int
) -> None:
    client = TestClient(failing_app())
    response = client.request(method, path, headers={"Origin": ORIGIN}, **kwargs)  # type: ignore[arg-type]
    assert response.status_code == status
    assert_headers(response.headers, API_HEADERS)
    assert response.headers["access-control-allow-origin"] == ORIGIN


def test_rate_limited_response_keeps_api_security_headers() -> None:
    limiter = AsyncMock(side_effect=HTTPException(429, "Too many requests"))
    with (
        patch("app.api.board.enforce_rate_limit", limiter),
        TestClient(create_app(make_settings())) as client,
    ):
        response = client.post("/api/v1/board/position", json={}, headers={"Origin": ORIGIN})
    assert response.status_code == 429
    assert_headers(response.headers, API_HEADERS)
    assert response.headers["access-control-allow-origin"] == ORIGIN
