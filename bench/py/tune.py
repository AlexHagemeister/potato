"""The tuner: Bayesian optimisation (Optuna's TPE sampler) over a ranker's params, driving bench:serve.

    bench/.venv/bin/python -I bench/py/tune.py --ranker dummy --dataset letterboxd --trials 100

It starts one long-lived `bun bench/src/serve.ts` and sends it one trial per line, so data loads once. Each trial
is scored on the tuning users only. The best params are then rounded to coarse steps and scored again on the
tuning users. Held-out users are scored only with --heldout: issue 284's discipline is to look at them once, at the
end, after the params are chosen (the final look is bench:eval, which also applies the bar). Trials and results go to <data dir>/tuning/<ranker>-<dataset>-<time>.json.

A ranker's search space lives in SPACES below. The dummy ranker's space proves the loop; the real ranker's
space comes with it in the next PR.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import optuna

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run with -I
from common import REPO, data_dir, write_json, git_head

# name -> (low, high, coarse step for the final rounding)
SPACES: dict[str, dict[str, tuple[float, float, float]]] = {
    "dummy": {
        "decay": (0.5, 1.0, 0.05),
        "popWeight": (-1.0, 1.0, 0.1),
    },
    # The new For You (src/core/for-you). Watchlist, Pass and Skip weights, the draw and the caps are hand-set and
    # stay out of the space. The fame penalty is never negative: a negative one would just be Popular again.
    "for_you_new": {
        "creator": (0.0, 2.0, 0.25),
        "cast": (0.0, 2.0, 0.25),
        "keyword": (0.0, 2.0, 0.25),
        "genre": (0.0, 2.0, 0.25),
        "language": (0.0, 2.0, 0.25),
        "studio": (0.0, 2.0, 0.25),
        "balance": (0.0, 1.0, 0.1),
        "decay": (0.7, 1.0, 0.05),
        "quality": (0.0, 0.3, 0.05),
        "fame": (0.0, 0.3, 0.05),
        "nearRepeat": (0.0, 0.5, 0.05),
        "curve": (0.25, 3.0, 0.25),
    },
}


class Server:
    def __init__(self, datasets: list[str]):
        self.proc = subprocess.Popen(
            ["bun", "--no-env-file", "bench/src/serve.ts", f"--datasets={','.join(datasets)}"],
            cwd=REPO, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
        )
        ready = json.loads(self.proc.stdout.readline())
        if not ready.get("ready"):
            raise SystemExit(f"bench:serve did not start: {ready}")
        self.next_id = 0

    def score(self, **req) -> dict:
        self.next_id += 1
        req["id"] = self.next_id
        self.proc.stdin.write(json.dumps(req) + "\n")
        self.proc.stdin.flush()
        res = json.loads(self.proc.stdout.readline())
        if "error" in res:
            raise RuntimeError(res["error"])
        return res

    def close(self) -> None:
        self.proc.stdin.close()
        self.proc.wait(timeout=30)


def round_to(x: float, step: float) -> float:
    return round(round(x / step) * step, 6)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ranker", default="dummy")
    ap.add_argument("--dataset", default="letterboxd")
    ap.add_argument("--trials", type=int, default=50)
    ap.add_argument("--view", default="dealt")
    ap.add_argument("--seed", type=int, default=284)
    ap.add_argument("--heldout", action="store_true", help="also score the rounded params on held-out users (once, at the end)")
    ap.add_argument("--fixed", default="{}", help="JSON params held fixed in every trial (a variant), merged under the tuned ones")
    a = ap.parse_args()
    space = SPACES[a.ranker]
    fixed = json.loads(a.fixed)
    server = Server([a.dataset])
    trials = []

    def objective(trial: optuna.Trial) -> float:
        params = {**fixed, **{k: trial.suggest_float(k, lo, hi) for k, (lo, hi, _) in space.items() if k not in fixed}}
        res = server.score(ranker=a.ranker, params=params, dataset=a.dataset, group="tune", view=a.view)
        trials.append({"params": params, **res})
        print(f"trial {trial.number:>3}: objective {res['objective']:.4f} recall {res['recall']:.4f} "
              f"variety fails {res['varietyFailRate']:.1%} tape misses {res.get('tapeMisses', 0)} ({res['seconds']:.1f}s) {params}", flush=True)
        return res["objective"]

    optuna.logging.set_verbosity(optuna.logging.WARNING)
    study = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=a.seed))
    t0 = time.time()
    study.optimize(objective, n_trials=a.trials)
    rounded = {**fixed, **{k: round_to(v, space[k][2]) for k, v in study.best_params.items()}}
    tune_rounded = server.score(ranker=a.ranker, params=rounded, dataset=a.dataset, group="tune", view=a.view)
    heldout = server.score(ranker=a.ranker, params=rounded, dataset=a.dataset, group="heldout", view=a.view) if a.heldout else None
    server.close()
    out = {
        "ranker": a.ranker, "dataset": a.dataset, "view": a.view, "trials": trials,
        "best": study.best_params, "bestObjective": study.best_value, "rounded": rounded,
        "tuneRounded": tune_rounded, "heldout": heldout, "seconds": time.time() - t0, "gitHead": git_head(),
    }
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    path = data_dir() / "tuning" / f"{a.ranker}-{a.dataset}-{stamp}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json(path, out)
    print(f"\nbest (tuning) {study.best_value:.4f} at {study.best_params}")
    print(f"rounded {rounded}: tuning {tune_rounded['objective']:.4f} (recall {tune_rounded['recall']:.4f})")
    if heldout:
        print(f"held-out {heldout['objective']:.4f} (recall {heldout['recall']:.4f}, pass rate {heldout['passRate']:.4f})")
    print(f"{a.trials} trials in {time.time() - t0:.0f}s. Written to {path}")


if __name__ == "__main__":
    main()
