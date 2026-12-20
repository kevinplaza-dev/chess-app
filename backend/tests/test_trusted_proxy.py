from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.services.security import Security
from tests.helpers import ORIGIN, make_settings

SPOOFED = "198.51.100.1"
VISITOR = "203.0.113.7"


def limited_address(target: str, peer: str, forwarded: str | None, **settings: Any) -> str:
    """The address a rate limit sees for one request (or socket opening) from `peer`."""
    headers = {"Origin": ORIGIN}
    if forwarded is not None:
        headers["X-Forwarded-For"] = forwarded
    limiter = AsyncMock(side_effect=HTTPException(429))
    with (
        patch.object(Security, "throttle_key", lambda self, scope, address: address),
        patch(f"app.api.{target}.enforce_rate_limit", limiter),
        TestClient(create_app(make_settings(**settings)), client=(peer, 50000)) as client,
    ):
        if target == "games":
            with (
                pytest.raises(WebSocketDisconnect),
                client.websocket_connect(f"/api/v1/games/{uuid4()}/ws", headers=headers),
            ):
                pass
        else:
            response = client.post("/api/v1/board/position", json={}, headers=headers)
            assert response.status_code == 429
    assert limiter.await_args is not None
    return str(limiter.await_args.args[1])


@pytest.mark.parametrize("target", ["board", "games"])
def test_forwarded_for_is_ignored_by_default(target: str) -> None:
    assert limited_address(target, "10.0.0.2", f"{SPOOFED}, {VISITOR}") == "10.0.0.2"


@pytest.mark.parametrize("target", ["board", "games"])
def test_untrusted_peer_cannot_spoof(target: str) -> None:
    address = limited_address(target, "192.0.2.9", VISITOR, trusted_proxy_ips=["10.0.0.0/8"])
    assert address == "192.0.2.9"


@pytest.mark.parametrize("target", ["board", "games"])
def test_trusted_peer_gives_the_right_most_untrusted_hop(target: str) -> None:
    # A client-supplied value sits left of the hop the first trusted proxy appended.
    forwarded = f"{SPOOFED}, {VISITOR}, 10.0.0.3"
    address = limited_address(target, "10.0.0.2", forwarded, trusted_proxy_ips=["10.0.0.0/8"])
    assert address == VISITOR


def test_exact_entry_trusts_only_that_host() -> None:
    trusted = {"trusted_proxy_ips": ["10.0.0.2/32"]}
    assert limited_address("board", "10.0.0.2", SPOOFED, **trusted) == SPOOFED
    assert limited_address("board", "10.0.0.3", SPOOFED, **trusted) == "10.0.0.3"


@pytest.mark.parametrize("target", ["board", "games"])
@pytest.mark.parametrize(
    ("forwarded", "expected"),
    [
        ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
        ("2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"),
        ("::ffff:203.0.113.7", VISITOR),
        (VISITOR, VISITOR),
    ],
)
def test_ipv6_clients_share_their_64(target: str, forwarded: str, expected: str) -> None:
    address = limited_address(target, "10.0.0.2", forwarded, trusted_proxy_ips=["10.0.0.2/32"])
    assert address == expected


def test_environment_variable_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRUSTED_PROXY_IPS", '["10.0.0.0/8", "fd00::1"]')
    assert make_settings().trusted_proxy_ips == ["10.0.0.0/8", "fd00::1/128"]


@pytest.mark.parametrize("value", ["", "  ", "[]"])
def test_empty_environment_variable_trusts_nothing(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    # A Blueprint `sync: false` prompt left blank sets the variable to "".
    monkeypatch.setenv("TRUSTED_PROXY_IPS", value)
    assert make_settings().trusted_proxy_ips == []


@pytest.mark.parametrize("value", ["10.0.0.1", "[10.0.0.1]", '"10.0.0.1"'])
def test_environment_variable_must_be_a_json_list(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("TRUSTED_PROXY_IPS", value)
    with pytest.raises(ValidationError, match="trusted_proxy_ips"):
        make_settings()


@pytest.mark.parametrize("entry", ["*", "nginx", "10.0.0.1/8", "", "0.0.0.0/0", "::/0"])
def test_rejects_entries_that_are_not_exact_networks(entry: str) -> None:
    with pytest.raises(ValidationError, match="TRUSTED_PROXY_IPS"):
        make_settings(trusted_proxy_ips=[entry])
