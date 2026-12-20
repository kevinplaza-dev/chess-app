import json
import re
import shlex
from pathlib import Path

from uvicorn.main import main as uvicorn_cli


def test_production_command_sends_no_server_header_and_ignores_proxy_headers() -> None:
    dockerfile = (Path(__file__).parents[1] / "Dockerfile").read_text()
    match = re.search(r"^CMD (.+)$", dockerfile, re.MULTILINE)
    assert match is not None
    shell_line = json.loads(match.group(1))[-1].replace("${PORT:-8000}", "8000")
    args = shlex.split(shell_line.removeprefix("exec "))
    assert args[0] == "uvicorn"
    params = uvicorn_cli.make_context("uvicorn", args[1:]).params
    assert params["server_header"] is False
    assert params["proxy_headers"] is False
