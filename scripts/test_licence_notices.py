import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class LicenceNoticesTest(unittest.TestCase):
    def test_site_ships_the_same_notices_as_the_repo(self) -> None:
        shipped = ROOT / "frontend" / "public" / "licenses" / "pieces.txt"
        source = ROOT / "THIRD_PARTY_NOTICES.md"
        self.assertEqual(shipped.read_text(encoding="utf-8"), source.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
