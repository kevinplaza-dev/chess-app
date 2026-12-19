from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.config import DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR, Settings
from app.db.session import get_session
from app.main import create_app

UNIT_DATABASE_URL = "postgresql+psycopg://test:test@127.0.0.1:1/chess_test"
ORIGIN = "http://localhost:5173"


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "database_url": SecretStr(UNIT_DATABASE_URL),
        "jwt_secret": SecretStr("unit-test-key-that-is-never-used-for-production-123456"),
        "app_env": "test",
        "bcrypt_rounds": 4,
        "cors_origins": [ORIGIN],
        **overrides,
    }
    return Settings(_env_file=None, **values)


def production(**overrides: Any) -> Settings:
    return make_settings(
        app_env="production", bcrypt_rounds=12, cors_origins=["https://chess.example"], **overrides
    )


def test_default_is_ten_per_hour() -> None:
    assert DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR == 10
    assert make_settings().register_rate_limit_per_hour == 10
    assert production().register_rate_limit_per_hour == 10


@pytest.mark.parametrize("env", ["development", "test"])
def test_disposable_stacks_may_raise_the_limit(env: str) -> None:
    rounds = 4 if env == "test" else 12
    settings = make_settings(app_env=env, bcrypt_rounds=rounds, register_rate_limit_per_hour=1000)
    assert settings.register_rate_limit_per_hour == 1000


def test_environment_variable_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REGISTER_RATE_LIMIT_PER_HOUR", "250")
    assert make_settings().register_rate_limit_per_hour == 250


@pytest.mark.parametrize("value", [11, 1000])
def test_production_rejects_a_raised_limit(value: int) -> None:
    with pytest.raises(ValidationError, match="REGISTER_RATE_LIMIT_PER_HOUR"):
        production(register_rate_limit_per_hour=value)


def test_production_rejects_a_raised_limit_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("REGISTER_RATE_LIMIT_PER_HOUR", "1000")
    with pytest.raises(ValidationError, match="REGISTER_RATE_LIMIT_PER_HOUR"):
        production()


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
