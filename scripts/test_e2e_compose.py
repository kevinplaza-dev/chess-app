"""compose.e2e.yaml must not read the development .env (python3 -m unittest)."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = (ROOT / "compose.e2e.yaml").read_text(encoding="utf-8")
# Files whose e2e commands people and CI run as written.
COMMAND_FILES = (".github/workflows/ci.yml", "README.md", "docs/DOCKER_MAC.md", "docs/PHASE13.md")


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

    def test_e2e_commands_pin_the_project(self) -> None:
        # COMPOSE_PROJECT_NAME (from .env or the shell) overrides `name: chess-e2e`.
        for name in COMMAND_FILES:
            for line in (ROOT / name).read_text(encoding="utf-8").splitlines():
                if re.search(r"docker compose .*-f compose\.e2e\.yaml", line):
                    with self.subTest(file=name, line=line.strip()):
                        self.assertIn("docker compose -p chess-e2e -f compose.e2e.yaml", line)


if __name__ == "__main__":
    unittest.main()
