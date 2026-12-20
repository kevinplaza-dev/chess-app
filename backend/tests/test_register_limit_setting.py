import secrets
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.config import DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR, Settings
from app.db.session import get_session
from app.main import create_app
from tests.helpers import ORIGIN, make_settings


def production(**overrides: Any) -> Settings:
    values: dict[str, Any] = {"jwt_secret": SecretStr(secrets.token_hex(32)), **overrides}
    return make_settings(
        app_env="production", bcrypt_rounds=12, cors_origins=["https://chess.example"], **values
    )


def test_default_is_ten_per_hour() -> None:
    assert DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR == 10
    assert make_settings().register_rate_limit_per_hour == 10
    assert production().register_rate_limit_per_hour == 10


@pytest.mark.parametrize(("env", "rounds"), [("development", 12), ("test", 4)])
def test_disposable_stacks_may_raise_the_limit(env: str, rounds: int) -> None:
    settings = make_settings(app_env=env, bcrypt_rounds=rounds, register_rate_limit_per_hour=1000)
    assert settings.register_rate_limit_per_hour == 1000


def test_environment_variable_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REGISTER_RATE_LIMIT_PER_HOUR", "250")
    assert make_settings().register_rate_limit_per_hour == 250


@pytest.mark.parametrize(("value", "from_env"), [(11, False), (1000, False), (1000, True)])
def test_production_rejects_a_raised_limit(
    monkeypatch: pytest.MonkeyPatch, value: int, from_env: bool
) -> None:
    if from_env:
        monkeypatch.setenv("REGISTER_RATE_LIMIT_PER_HOUR", str(value))
    overrides = {} if from_env else {"register_rate_limit_per_hour": value}
    with pytest.raises(ValidationError, match="REGISTER_RATE_LIMIT_PER_HOUR"):
        production(**overrides)


def test_production_may_lower_the_limit() -> None:
    assert production(register_rate_limit_per_hour=3).register_rate_limit_per_hour == 3


@pytest.mark.parametrize("value", [0, -1, 10_001])
def test_out_of_range_values_are_rejected(value: int) -> None:
    with pytest.raises(ValidationError):
        make_settings(register_rate_limit_per_hour=value)


class Stop(Exception):
    pass


def test_register_route_uses_the_setting() -> None:
    app = create_app(make_settings(register_rate_limit_per_hour=37))

    async def no_session() -> AsyncIterator[AsyncMock]:
        yield AsyncMock()

    app.dependency_overrides[get_session] = no_session
    limiter = AsyncMock(side_effect=Stop)
    with patch("app.api.auth.enforce_rate_limit", limiter), TestClient(app) as client:
        token = client.get("/api/v1/auth/csrf").json()["csrf_token"]
        with pytest.raises(Stop):
            client.post(
                "/api/v1/auth/register",
                headers={"Origin": ORIGIN, "X-CSRF-Token": token},
                json={
                    "username": "limit_check",
                    "email": "limit@example.com",
                    "password": "x" * 16,
                },
            )
    assert limiter.await_args is not None
    _, key, limit, window = limiter.await_args.args
    assert isinstance(key, str)
    assert (limit, window) == (37, 3600)


@pytest.mark.parametrize(
    "published",
    [
        "e2e-only-signing-key-never-use-in-production-0123456789",  # compose.e2e.yaml
        "test-only-signing-key-never-use-in-production-123456",  # compose.yaml test, CI
    ],
)
def test_production_refuses_the_published_secrets(published: str) -> None:
    # These keys are in the repository; tokens signed with them are forgeable.
    secret = SecretStr(published)
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        production(jwt_secret=secret)
    assert make_settings(jwt_secret=secret).jwt_secret == secret


@pytest.mark.parametrize(
    "published",
    [
        "test-only-signing-key-never-use-in-production-123456",  # compose.yaml, ci.yml, docs
        "unit-test-key-that-is-never-used-for-production-123456",  # tests/conftest.py
    ],
)
def test_production_refuses_every_published_test_secret(published: str) -> None:
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        production(jwt_secret=SecretStr(published))
