"""compose.e2e.yaml must not read the development .env (python3 -m unittest)."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = (ROOT / "compose.e2e.yaml").read_text(encoding="utf-8")
# Files whose e2e commands people and CI run as written.
COMMAND_FILES = (
    ".github/workflows/ci.yml",
    "README.md",
    "docs/DOCKER_MAC.md",
    "docs/PHASE13.md",
    "docs/REVIEW_FIXES.md",
    "docs/THEMES.md",
    "frontend/playwright.config.ts",
)
# Any spelling of a compose call on the e2e file, and the pinned form it must take.
E2E_CALL = re.compile(r"docker compose .*(?:-f|--file)[ =]compose\.e2e\.yaml")
PINNED = re.compile(r"docker compose (?:-p|--project-name)[ =]chess-e2e (?:-f|--file)[ =]compose\.e2e\.yaml")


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
        # Without the tmpfs the database lands in an anonymous volume that outlives `down`.
        self.assertRegex(COMPOSE, r"tmpfs:\s*\n\s*- /var/lib/postgresql/data")

    def test_e2e_commands_pin_the_project(self) -> None:
        # COMPOSE_PROJECT_NAME (from .env or the shell) overrides `name: chess-e2e`.
        for name in COMMAND_FILES:
            for line in (ROOT / name).read_text(encoding="utf-8").splitlines():
                if E2E_CALL.search(line):
                    with self.subTest(file=name, line=line.strip()):
                        self.assertRegex(line, PINNED)

    def test_pin_check_reads_every_spelling(self) -> None:
        for line in (
            "docker compose -f compose.e2e.yaml up",
            "docker compose --file compose.e2e.yaml up",
            "docker compose --file=compose.e2e.yaml up",
        ):
            with self.subTest(line=line):
                self.assertRegex(line, E2E_CALL)
                self.assertNotRegex(line, PINNED)
        for line in (
            "docker compose -p chess-e2e -f compose.e2e.yaml up",
            "docker compose --project-name chess-e2e --file compose.e2e.yaml up",
            "docker compose --project-name=chess-e2e --file=compose.e2e.yaml up",
        ):
            with self.subTest(line=line):
                self.assertRegex(line, PINNED)


if __name__ == "__main__":
    unittest.main()
