"""Shared paths and guards for the bench's Python steps.

Every dataset file, derived file and TMDB fixture lives in the bench data
directory, outside the repo (default ~/potato-bench-data, or POTATO_BENCH_DATA).
The bench refuses a data directory inside the repo, so nothing derived from a
dataset can be committed by accident.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def data_dir() -> Path:
    raw = os.environ.get("POTATO_BENCH_DATA") or str(Path.home() / "potato-bench-data")
    path = Path(raw).expanduser().resolve()
    if path == REPO or REPO in path.parents:
        raise SystemExit(f"Refusing: the bench data directory {path} is inside the repo. Use a directory outside it.")
    path.mkdir(parents=True, exist_ok=True)
    return path


def prepared_dir() -> Path:
    p = data_dir() / "prepared"
    p.mkdir(parents=True, exist_ok=True)
    return p


def write_json(path: Path, value) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w") as f:
        json.dump(value, f, separators=(",", ":"))
    tmp.replace(path)


def read_json(path: Path):
    with open(path) as f:
        return json.load(f)


def git_head() -> str:
    try:
        return subprocess.check_output(["git", "-C", str(REPO), "rev-parse", "--short", "HEAD"], text=True).strip()
    except Exception:
        return "unknown"
