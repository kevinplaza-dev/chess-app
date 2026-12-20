from pathlib import Path

DOCKERFILE = (Path(__file__).parents[1] / "Dockerfile").read_text()


def stage(name: str) -> str:
    """The Dockerfile lines of one build stage."""
    return DOCKERFILE.split(f" AS {name}\n", 1)[1].split("\nFROM ", 1)[0]


def test_production_image_runs_the_production_checks() -> None:
    # Render builds the last stage; a deploy that forgets APP_ENV must not run as development.
    assert DOCKERFILE.rstrip().split("\nFROM ")[-1].startswith("base AS production")
    assert "ENV APP_ENV=production" in stage("production")
    assert "APP_ENV" not in stage("base") and "APP_ENV" not in stage("development")
