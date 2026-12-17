import os

import pytest
from sqlalchemy.engine import make_url


@pytest.fixture
def test_database_url() -> str:
    """The dedicated test database. Tests TRUNCATE it, so refuse any name not ending in _test."""
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL or run the Compose test service")
    database = make_url(url).database
    if not database or not database.endswith("_test"):
        pytest.fail("TEST_DATABASE_URL must point to a database ending in _test")
    return url


@pytest.fixture(autouse=True)
def test_signing_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JWT_SECRET", "unit-test-key-that-is-never-used-for-production-123456")
