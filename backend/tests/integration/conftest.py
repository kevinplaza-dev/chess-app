import secrets
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.config import Settings
from app.main import create_app


@pytest.fixture
def auth_client(request: pytest.FixtureRequest, test_database_url: str) -> Iterator[TestClient]:
    url = test_database_url
    # HTTP requests commit independently, so reset only the dedicated test database.
    engine = create_engine(url)
    with engine.begin() as connection:
        connection.execute(text("TRUNCATE TABLE users CASCADE"))
        connection.execute(text("TRUNCATE TABLE auth_throttles"))
    engine.dispose()
    mode = getattr(request, "param", "test")
    production = mode == "production"
    if mode in ("America/New_York", "Asia/Kathmandu"):
        # Apply to every application connection, including pooled connections after
        # service commits. A SET on the cleanup connection would not affect the app.
        url = (
            make_url(url)
            .update_query_dict({"options": f"-c timezone={mode}"})
            .render_as_string(hide_password=False)
        )
    origin = "https://chess.example.com" if production else "http://localhost:5173"
    settings = Settings(
        database_url=SecretStr(url),
        app_env="production" if production else "test",
        bcrypt_rounds=12 if production else 4,
        cors_origins=[origin],
        _env_file=None,
        # Production refuses the published test key that the other modes read from the env.
        **({"jwt_secret": SecretStr(secrets.token_hex(32))} if production else {}),
    )
    with TestClient(
        create_app(settings),
        headers={"Origin": origin},
        base_url="https://testserver" if production else "http://testserver",
    ) as client:
        yield client
