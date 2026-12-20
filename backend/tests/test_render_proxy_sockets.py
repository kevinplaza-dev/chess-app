"""Game sockets see the same address as HTTP behind the Render chain (unit, limiter mocked)."""

import pytest

from tests.integration.test_render_proxy_chain import EDGE, NGINX, RENDER, chain
from tests.test_trusted_proxy import limited_address


@pytest.mark.parametrize("target", ["board", "games"])
@pytest.mark.parametrize(
    ("forwarded", "expected"),
    [
        (chain("203.0.113.5"), "203.0.113.5"),
        (chain("203.0.113.5", "192.0.2.1, 198.51.100.20"), "203.0.113.5"),
        (chain("2001:db8:1:2::9", edge="2606:4700::1"), "2001:db8:1:2::/64"),
    ],
)
def test_render_chain_gives_the_visitor(target: str, forwarded: str, expected: str) -> None:
    assert limited_address(target, NGINX, forwarded, trusted_proxy_ips=RENDER) == expected


@pytest.mark.parametrize("target", ["board", "games"])
def test_render_chain_without_cloudflare_gives_the_edge(target: str) -> None:
    forwarded = chain("203.0.113.5")
    assert limited_address(target, NGINX, forwarded, trusted_proxy_ips=["10.0.0.0/8"]) == EDGE
