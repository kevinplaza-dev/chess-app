"""Client addresses behind the intended Render chain, with the real rate limiter.

visitor -> Cloudflare (appends the visitor) -> Render load balancer (appends the Cloudflare
edge, 10.x) -> nginx (appends the balancer) -> API (TCP peer: nginx's private address).
The header layout is from public reports, not a real deploy: see "Behind Render" in SECURITY.md.
"""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, text

from app.config import Settings
from app.main import create_app
from tests.integration.helpers import mutation, register

ORIGIN = "https://chess.example.com"
NGINX = "10.214.3.7"  # nginx's private address, the API's TCP peer
BALANCER = "10.21.157.68"  # Render's load balancer, nginx's TCP peer
EDGE = "104.22.17.40"  # one Cloudflare edge that many visitors share
# https://www.cloudflare.com/ips/ (checked 2026-12-20; the list changes rarely).
CLOUDFLARE = [
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
    "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22", "2400:cb00::/32",
    "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32",
    "2a06:98c0::/29", "2c0f:f248::/32",
]  # fmt: skip
RENDER = ["10.0.0.0/8", *CLOUDFLARE]


def chain(visitor: str, supplied: str | None = None, edge: str = EDGE) -> str:
    """The X-Forwarded-For the API receives from nginx for one visitor request."""
    return ", ".join([*([supplied] if supplied else []), visitor, edge, BALANCER])


@pytest.fixture
def render_api(request: pytest.FixtureRequest, test_database_url: str) -> Iterator[TestClient]:
    engine = create_engine(test_database_url)
    with engine.begin() as connection:
        connection.execute(text("TRUNCATE TABLE users CASCADE"))
        connection.execute(text("TRUNCATE TABLE auth_throttles"))
    engine.dispose()
    settings = Settings(
        database_url=SecretStr(test_database_url),
        app_env="test",
        bcrypt_rounds=4,
        cors_origins=[ORIGIN],
        trusted_proxy_ips=request.param,
        _env_file=None,
    )
    with TestClient(create_app(settings), client=(NGINX, 50000), headers={"Origin": ORIGIN}) as c:
        yield c


def visitor(api: TestClient, forwarded: str) -> TestClient:
    """A caller reaching the API through nginx with this X-Forwarded-For (same event loop)."""
    other = TestClient(
        api.app, client=(NGINX, 50000), headers={"Origin": ORIGIN, "X-Forwarded-For": forwarded}
    )
    other.portal = api.portal
    return other


def board(client: TestClient) -> int:
    return client.post("/api/v1/board/position", json={}).status_code


@pytest.mark.parametrize("render_api", [RENDER], indirect=True)
def test_each_visitor_behind_one_edge_has_its_own_budget(render_api: TestClient) -> None:
    for attempt in range(120):
        # A fresh forged value each time: still the same budget.
        assert board(visitor(render_api, chain("203.0.113.5", f"192.0.2.{attempt}"))) == 200
    assert board(visitor(render_api, chain("203.0.113.5", "198.51.100.20"))) == 429
    assert board(visitor(render_api, chain("203.0.113.5", edge="162.158.1.1"))) == 429
    # Forging someone else's address neither spends nor borrows their budget.
    assert board(visitor(render_api, chain("198.51.100.20"))) == 200
    assert board(visitor(render_api, chain("2001:db8:1:2::9"))) == 200


@pytest.mark.parametrize("render_api", [RENDER], indirect=True)
def test_one_address_cannot_lock_the_owner_out(render_api: TestClient) -> None:
    owner = visitor(render_api, chain("198.51.100.20"))
    register(owner, "owner")
    attacker = visitor(render_api, chain("203.0.113.66", "198.51.100.20"))
    wrong = {"email": "owner@example.com", "password": "wrong"}
    for _ in range(10):
        assert mutation(attacker, "login", wrong).status_code == 401
    assert mutation(attacker, "login", wrong).status_code == 429
    right = {"email": "owner@example.com", "password": "Long-password-123"}
    assert mutation(owner, "login", right).status_code == 200


@pytest.mark.parametrize("render_api", [["10.0.0.0/8"]], indirect=True)
def test_trusting_only_render_keys_every_visitor_by_the_cloudflare_edge(
    render_api: TestClient,
) -> None:
    # Why TRUSTED_PROXY_IPS on Render must list Cloudflare too: without it the
    # right-most untrusted hop is the edge, so visitors sharing an edge share a budget.
    for _ in range(120):
        assert board(visitor(render_api, chain("203.0.113.5"))) == 200
    assert board(visitor(render_api, chain("198.51.100.20"))) == 429


@pytest.mark.parametrize("render_api", [[]], indirect=True)
def test_default_ignores_the_chain(render_api: TestClient) -> None:
    for _ in range(120):
        assert board(visitor(render_api, chain("203.0.113.5"))) == 200
    assert board(visitor(render_api, chain("198.51.100.20"))) == 429
