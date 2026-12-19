"""The network smokes register accounts, so they refuse non-loopback targets by default."""

import importlib
import sys
from pathlib import Path
from types import ModuleType

import pytest

SCRIPTS = str(Path(__file__).resolve().parents[1] / "scripts")
SMOKE_VARS = ("SMOKE_API_URL", "SMOKE_PEER_URL", "SMOKE_ORIGIN", "SMOKE_ALLOW_REMOTE")


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.syspath_prepend(SCRIPTS)
    for name in SMOKE_VARS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("CORS_ORIGINS", raising=False)


def load(module: str = "wire_smoke") -> ModuleType:
    for name in ("matchmaking_smoke", "delivery_smoke", "wire_smoke"):
        sys.modules.pop(name, None)
    return importlib.import_module(module)


@pytest.mark.parametrize("variable", ["SMOKE_API_URL", "SMOKE_PEER_URL", "SMOKE_ORIGIN"])
@pytest.mark.parametrize(
    "url",
    [
        "https://example.com",
        "http://10.0.0.5:8000",
        "http://127.0.0.1.example.com:8000",
        "http://localhost@evil.example:8000",
    ],
)
def test_smoke_refuses_remote_url(
    monkeypatch: pytest.MonkeyPatch, variable: str, url: str
) -> None:
    monkeypatch.setenv(variable, url)
    with pytest.raises(SystemExit, match="SMOKE_ALLOW_REMOTE=1"):
        load()


def test_smoke_peer_is_checked_for_matchmaking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SMOKE_PEER_URL", "https://example.com")
    with pytest.raises(SystemExit):
        load("matchmaking_smoke")


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:8000", "http://localhost:8100", "http://[::1]:8001"]
)
def test_smoke_accepts_loopback(monkeypatch: pytest.MonkeyPatch, url: str) -> None:
    for variable in ("SMOKE_API_URL", "SMOKE_PEER_URL", "SMOKE_ORIGIN"):
        monkeypatch.setenv(variable, url)
    smoke = load()
    assert (smoke.BASE, smoke.PEER, smoke.ORIGIN) == (url, url, url)


def test_smoke_defaults_are_loopback() -> None:
    smoke = load()
    assert smoke.BASE == smoke.PEER == "http://127.0.0.1:8000"


def test_smoke_allows_remote_only_when_opted_in(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SMOKE_API_URL", "https://example.com")
    monkeypatch.setenv("SMOKE_ALLOW_REMOTE", "1")
    assert load().BASE == "https://example.com"
