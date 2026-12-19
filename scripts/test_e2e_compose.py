"""compose.e2e.yaml must not read the development .env (python3 -m unittest)."""

import re
import unittest
from pathlib import Path

COMPOSE = (Path(__file__).resolve().parents[1] / "compose.e2e.yaml").read_text(encoding="utf-8")


class E2EComposeTests(unittest.TestCase):
    def test_no_env_file(self) -> None:
        self.assertNotRegex(COMPOSE, re.compile(r"^\s*env_file\s*:", re.MULTILINE))

    def test_fixed_test_only_jwt_secret(self) -> None:
        match = re.search(r"^\s*JWT_SECRET:\s*(\S+)\s*$", COMPOSE, re.MULTILINE)
        self.assertIsNotNone(match)
        assert match is not None
        secret = match.group(1)
        self.assertIn("e2e-only", secret)
        self.assertNotIn("$", secret)
        self.assertGreaterEqual(len(secret.encode()), 32)

    def test_no_host_interpolation_or_named_volumes(self) -> None:
        self.assertNotIn("${", COMPOSE)
        self.assertNotRegex(COMPOSE, re.compile(r"^volumes\s*:", re.MULTILINE))


if __name__ == "__main__":
    unittest.main()
