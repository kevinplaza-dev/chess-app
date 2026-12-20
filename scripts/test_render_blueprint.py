"""render.yaml keeps the plans and settings docs/DEPLOY.md describes (python3 -m unittest)."""

import unittest
from pathlib import Path

try:
    import yaml
except ImportError:  # PyYAML comes with backend/requirements*.lock (CI installs it).
    yaml = None

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipIf(yaml is None, "PyYAML not installed")
class RenderBlueprintTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        blueprint = yaml.safe_load((ROOT / "render.yaml").read_text(encoding="utf-8"))
        cls.services = {service["name"]: service for service in blueprint["services"]}
        cls.databases = {database["name"]: database for database in blueprint["databases"]}

    def env(self, name: str) -> dict[str, dict]:
        return {entry["key"]: entry for entry in self.services[name]["envVars"]}

    def test_only_the_api_is_paid(self) -> None:
        self.assertEqual(self.services["chess-web"]["plan"], "free")
        self.assertEqual(self.databases["chess-db"]["plan"], "free")
        self.assertEqual(self.services["chess-api"]["type"], "pserv")
        self.assertNotEqual(self.services["chess-api"]["plan"], "free")

    def test_api_runs_as_production_with_generated_secret(self) -> None:
        env = self.env("chess-api")
        self.assertEqual(env["APP_ENV"]["value"], "production")
        self.assertIs(env["JWT_SECRET"]["generateValue"], True)
        self.assertEqual(env["DATABASE_URL"]["fromDatabase"]["name"], "chess-db")
        self.assertIs(env["CORS_ORIGINS"]["sync"], False)
        self.assertIs(env["TRUSTED_PROXY_IPS"]["sync"], False)
        self.assertEqual(self.services["chess-api"]["preDeployCommand"], "alembic upgrade head")

    def test_nginx_reaches_the_private_api(self) -> None:
        upstream = self.env("chess-web")["API_UPSTREAM"]["fromService"]
        self.assertEqual(upstream, {"name": "chess-api", "type": "pserv", "property": "hostport"})

    def test_database_is_private(self) -> None:
        self.assertEqual(self.databases["chess-db"]["ipAllowList"], [])


if __name__ == "__main__":
    unittest.main()
