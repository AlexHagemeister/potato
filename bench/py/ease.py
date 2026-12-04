"""The ceiling: EASE (Steck 2019, https://arxiv.org/abs/1905.03375) on each dataset's own ratings.

    bench/.venv/bin/python -I bench/py/ease.py [letterboxd|movielens|trakt ...]

Offline only, never shipped, and it reads no TMDB data. It trains on the interactions prepare.py set aside
(users outside the sample, before the time cutoff where there is one, plus the sampled users' input), never on a
hidden title. Every interaction counts as a 1 (Steck's setup). The item set is the MAX_ITEMS most-interacted titles
with at least MIN_COUNT interactions, so the item-item matrix fits in memory.

The L2 weight is picked from LAMBDAS on the tuning users' recall@20 and then used for everyone. Writes
prepared/<dataset>.ease.json: each sampled user's top TOP_N titles, best first, input titles left out.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run with -I
from common import prepared_dir, read_json, write_json, git_head

MAX_ITEMS = {"letterboxd": 15_000, "movielens": 15_000, "trakt": 12_000}
MIN_COUNT = 5
LAMBDAS = [300.0, 1000.0, 3000.0, 10000.0, 30000.0, 100000.0, 300000.0]
TOP_N = 100
K = 20


def fit(G: np.ndarray, lam: float) -> np.ndarray:
    P = G.copy()
    P[np.diag_indices_from(P)] += lam
    P = np.linalg.inv(P)
    B = P / (-np.diag(P))
    B[np.diag_indices_from(B)] = 0.0
    return B


def recall_at_k(scores: np.ndarray, users: list[dict], inputs: list[np.ndarray], items: np.ndarray, index: dict) -> float:
    vals = []
    for u, row, inp in zip(users, scores, inputs):
        row = row.copy()
        row[inp] = -np.inf
        top = np.argpartition(-row, K)[:K]
        top_keys = set(items[top])
        targets = set(u["targets"])
        hits = len(top_keys & targets)
        vals.append(hits / min(K, len(targets)))
    return float(np.mean(vals))


def run(name: str) -> None:
    t0 = time.time()
    data = np.load(prepared_dir() / f"{name}.train.npz")
    uid, key = data["uid"], data["key"]
    df = pd.DataFrame({"uid": uid, "key": key}).drop_duplicates()
    counts = df.key.value_counts()
    counts = counts[counts >= MIN_COUNT].iloc[: MAX_ITEMS[name]]
    items = counts.index.to_numpy()
    index = {k: i for i, k in enumerate(items)}
    df = df[df.key.isin(index)]
    rows = pd.Categorical(df.uid).codes
    cols = df.key.map(index).to_numpy()
    X = sp.csr_matrix((np.ones(len(df), dtype=np.float32), (rows, cols)), shape=(rows.max() + 1, len(items)))
    print(f"[{name}] X {X.shape[0]:,} users x {X.shape[1]:,} items, {X.nnz:,} interactions ({time.time() - t0:.0f}s)", flush=True)
    G = (X.T @ X).toarray().astype(np.float64)

    prepared = read_json(prepared_dir() / f"{name}.users.json")
    users = prepared["users"]
    inputs = [np.array([index[s["k"]] for s in u["input"] if s["k"] in index], dtype=np.int64) for u in users]
    U = sp.csr_matrix(
        (np.ones(sum(len(i) for i in inputs), dtype=np.float64), (np.repeat(np.arange(len(users)), [len(i) for i in inputs]), np.concatenate(inputs))),
        shape=(len(users), len(items)),
    )
    tune = [i for i, u in enumerate(users) if u["group"] == "tune"]
    best = None
    for lam in LAMBDAS:
        B = fit(G, lam)
        r = recall_at_k(np.asarray(U[tune] @ B), [users[i] for i in tune], [inputs[i] for i in tune], items, index)
        print(f"[{name}] lambda {lam:>6.0f}: tuning recall@20 {r:.4f} ({time.time() - t0:.0f}s)", flush=True)
        if best is None or r > best[1]:
            best = (lam, r, B)
    lam, _, B = best
    scores = np.asarray(U @ B)
    out = {}
    for u, row, inp in zip(users, scores, inputs):
        row[inp] = -np.inf
        top = np.argpartition(-row, TOP_N)[:TOP_N]
        top = top[np.argsort(-row[top])]
        out[u["id"]] = [str(items[i]) for i in top if np.isfinite(row[i])]
    write_json(prepared_dir() / f"{name}.ease.json", {
        "dataset": name, "lambda": lam, "items": len(items), "minCount": MIN_COUNT, "gitHead": git_head(), "users": out,
    })
    print(f"[{name}] wrote EASE top {TOP_N} for {len(out)} users, lambda {lam} ({time.time() - t0:.0f}s)", flush=True)


if __name__ == "__main__":
    for name in sys.argv[1:] or ["trakt", "movielens", "letterboxd"]:
        run(name)
