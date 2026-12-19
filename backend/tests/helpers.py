"""Settings for unit tests: no .env, an unreachable database, test-strength hashing."""

from typing import Any

from pydantic import SecretStr

from app.config import Settings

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
