"""Step 1 of the bench: sample users from each dataset and split them for hide-and-find.

    bench/.venv/bin/python -I bench/py/prepare.py [letterboxd|movielens|trakt ...]

Reads the raw dataset files from the bench data directory and writes, per dataset:
  prepared/<dataset>.users.json      the sampled users, their input signals and hidden titles
  prepared/<dataset>.catalogue.json  every title with its rating count (the head cut, scoring only), and the
                                     titles known at the cutoff (what rankers and the catalogue view may use)
  prepared/<dataset>.train.npz       (EASE only) the interactions EASE may train on

Trakt: usernames are never read (explicit column list), and only movie and show entries are kept.
A stripped extract (trakt/stripped.parquet) is written once; the raw parquet can then be deleted.

Ratings are put on Potato's scale (0.5 to 10). A positive is a rating of 8 or more, or a Watchlist add.
An against-signal is a rating under 5. See bench/README.md for the split rules.
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent))  # run with -I
from common import data_dir, prepared_dir, write_json, git_head

SEED = 284
PER_BUCKET = 200  # users per profile-size bucket, per dataset: 600 per dataset
BUCKETS = [(10, 20), (20, 50), (50, 10**9)]
BUCKET_NAMES = ["10-20", "20-50", "50+"]
POSITIVE = 8.0
AGAINST = 5.0  # strictly under
MIN_RATED_INPUT = 10  # For You unlocks at 10 ratings
# Global time cutoffs (Ji et al. 2020): input is everything before, targets everything after.
CUTOFFS = {"movielens": "2021-01-01", "trakt": "2025-01-01"}
# Letterboxd has no timestamps: a random split hides this share of each user's positives and against-signals.
HIDE_SHARE = 0.2
# Letterboxd users all have 60+ ratings. To score small profiles, a user's input is cut to this many signals
# (a seeded random subset) according to the bucket the user is assigned to. None keeps the whole input.
LB_INPUT_SIZES = [15, 35, None]
EASE_TRAIN_USERS = {"letterboxd": 60_000, "movielens": 80_000, "trakt": None}


def bucket_of(n: int) -> int | None:
    for i, (lo, hi) in enumerate(BUCKETS):
        if lo <= n < hi:
            return i
    return None


def ts(s: str) -> float:
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc).timestamp()


# ---------------------------------------------------------------- loaders
# Each loader returns a DataFrame of events: uid (int), key (str "movie:603"), r (float or NaN), kind ("rating" |
# "watchlist"), t (epoch seconds or NaN). One row per (uid, key, kind), the latest kept.


def load_movielens() -> pd.DataFrame:
    base = data_dir() / "movielens" / "raw" / "ml-32m"
    links = pd.read_csv(base / "links.csv", dtype={"movieId": "int64", "tmdbId": "Int64"})
    links = links.dropna(subset=["tmdbId"])
    to_key = dict(zip(links["movieId"], "movie:" + links["tmdbId"].astype("int64").astype(str)))
    r = pd.read_csv(base / "ratings.csv", dtype={"userId": "int32", "movieId": "int32", "rating": "float32", "timestamp": "int64"})
    r["key"] = r["movieId"].map(to_key)
    r = r.dropna(subset=["key"])
    out = pd.DataFrame({"uid": r["userId"].astype("int64"), "key": r["key"], "r": r["rating"] * 2.0, "kind": "rating", "t": r["timestamp"].astype("float64")})
    return out.drop_duplicates(["uid", "key", "kind"], keep="last")


LB_CANDIDATES = 3000  # Letterboxd has 263k users; only this many random ones are read for sampling


def letterboxd_counts() -> pd.Series:
    films = pq.read_table(data_dir() / "letterboxd" / "films.parquet", columns=["tmdb_id", "num_ratings"]).to_pandas()
    films["key"] = "movie:" + films["tmdb_id"].astype("int64").astype(str)
    return films.groupby("key")["num_ratings"].sum()


def load_letterboxd(uids: set[int] | None = None) -> pd.DataFrame:
    """The ratings of these Letterboxd users (all 145M rows would not fit pandas on a laptop)."""
    base = data_dir() / "letterboxd"
    films = pq.read_table(base / "films.parquet", columns=["film_slug", "tmdb_id"]).to_pandas()
    slug_to_key = dict(zip(films["film_slug"], "movie:" + films["tmdb_id"].astype("int64").astype(str)))
    t = pq.read_table(base / "ratings.parquet", columns=["user_id", "film_slug", "rating"],
                      filters=[("user_id", "in", sorted(uids))] if uids is not None else None)
    slugs = t.column("film_slug").dictionary_encode().combine_chunks()
    dict_keys = np.array([slug_to_key.get(s) for s in slugs.dictionary.to_pylist()], dtype=object)
    key = dict_keys[slugs.indices.to_numpy()]
    out = pd.DataFrame({"uid": t.column("user_id").to_numpy().astype("int64"), "key": key, "r": t.column("rating").to_numpy() * 2.0})
    out["kind"] = "rating"
    out["t"] = np.nan
    # Two Letterboxd films can share a TMDB id; keep one row per (user, title).
    return out.drop_duplicates(["uid", "key", "kind"], keep="last")


def trakt_stripped() -> pd.DataFrame:
    """The Trakt events with usernames never read. Written once to trakt/stripped.parquet."""
    base = data_dir() / "trakt"
    out_path = base / "stripped.parquet"
    if out_path.exists():
        return pq.read_table(out_path).to_pandas()
    rows = {"uid": [], "key": [], "r": [], "kind": [], "t": []}
    uid = 0
    for shard in sorted(base.glob("train-*.parquet")):
        # Explicit columns: the username column is never loaded.
        table = pq.read_table(shard, columns=["ratings_json", "watchlist_json"])
        for ratings, watchlist in zip(table.column("ratings_json").to_pylist(), table.column("watchlist_json").to_pylist()):
            for e in ratings or []:
                k = trakt_key(e)
                if k and e.get("rating") is not None and e.get("rated_at"):
                    rows["uid"].append(uid); rows["key"].append(k); rows["r"].append(float(e["rating"]))
                    rows["kind"].append("rating"); rows["t"].append(ts(e["rated_at"].replace("Z", "+00:00")[:19]))
            for e in watchlist or []:
                k = trakt_key(e)
                if k and e.get("listed_at"):
                    rows["uid"].append(uid); rows["key"].append(k); rows["r"].append(float("nan"))
                    rows["kind"].append("watchlist"); rows["t"].append(ts(e["listed_at"].replace("Z", "+00:00")[:19]))
            uid += 1
    df = pd.DataFrame(rows)
    df = df.sort_values("t").drop_duplicates(["uid", "key", "kind"], keep="last")
    pq.write_table(pa.Table.from_pandas(df, preserve_index=False), out_path)
    return df


def trakt_key(e: dict) -> str | None:
    if e.get("type") == "movie" and e.get("movie") and e["movie"]["ids"].get("tmdb"):
        return f"movie:{e['movie']['ids']['tmdb']}"
    if e.get("type") == "show" and e.get("show") and e["show"]["ids"].get("tmdb"):
        return f"tv:{e['show']['ids']['tmdb']}"
    return None


LOADERS = {"movielens": load_movielens, "trakt": trakt_stripped}


# ---------------------------------------------------------------- splits


def signal(row) -> dict:
    out = {"k": row.key, "s": "watchlist" if row.kind == "watchlist" else "seen"}
    if row.kind == "rating":
        out["r"] = float(row.r)
    if not np.isnan(row.t):
        out["t"] = int(row.t)
    return out


def time_split(ev: pd.DataFrame, cutoff: float):
    """Input: every event before the cutoff. Targets: positives after it. Against: low ratings after it."""
    before = ev[ev.t < cutoff]
    after = ev[ev.t >= cutoff]
    input_keys = set(before.key)
    # One row per title, as Potato keeps one list per title. A title both rated and watchlisted before the cutoff
    # is Seen (a rated row beats a Watchlist row whatever their order); among rows of one kind the latest wins.
    inp = (
        before.assign(_wl=before.kind == "watchlist")
        .sort_values(["_wl", "t"], ascending=[True, False], kind="mergesort")
        .drop_duplicates("key", keep="first")
        .drop(columns="_wl")
        .sort_values("t", kind="mergesort")
    )
    after = after[~after.key.isin(input_keys)]
    pos = after[((after.kind == "rating") & (after.r >= POSITIVE)) | (after.kind == "watchlist")]
    # A Watchlist add later rated under 5 is not a positive.
    pos = pos[~((pos.kind == "watchlist") & pos.key.isin(set(after[(after.kind == "rating") & (after.r < AGAINST)].key)))]
    against = after[(after.kind == "rating") & (after.r < AGAINST)]
    return inp, sorted(set(pos.key)), sorted(set(against.key))


def random_split(ev: pd.DataFrame, rng: np.random.Generator):
    ev = ev.drop_duplicates("key")
    pos = ev[ev.r >= POSITIVE]
    ag = ev[ev.r < AGAINST]
    hide_pos = pos.sample(n=max(1, int(round(len(pos) * HIDE_SHARE))), random_state=rng) if len(pos) > 1 else pos.iloc[0:0]
    hide_ag = ag.sample(n=int(round(len(ag) * HIDE_SHARE)), random_state=rng) if len(ag) > 0 else ag.iloc[0:0]
    hidden = set(hide_pos.key) | set(hide_ag.key)
    inp = ev[~ev.key.isin(hidden)]
    return inp, sorted(set(hide_pos.key)), sorted(set(hide_ag.key))


def prepare(name: str) -> None:
    print(f"[{name}] loading", flush=True)
    rng = np.random.default_rng(SEED)
    if name == "letterboxd":
        lb_uids = rng.permutation(263_100)
        ev = load_letterboxd(set(int(x) for x in lb_uids[:LB_CANDIDATES]))
        counts = letterboxd_counts()
    else:
        ev = LOADERS[name]()
        counts = ev.groupby("key").size()
    cutoff = ts(CUTOFFS[name]) if name in CUTOFFS else None
    # "items" (counts over every event, the head cut) is for scoring only and never reaches a ranker. "known" is
    # what the catalogue view and rankers may use: the titles the dataset held at the cutoff, so a ranker cannot
    # learn which titles people will come to rate. Letterboxd has no times: every film it lists is known.
    known = sorted(set(ev[ev.t < cutoff].key)) if cutoff is not None else sorted(counts.index)
    catalogue = {"dataset": name, "items": {k: int(v) for k, v in counts.items()}, "known": known}
    write_json(prepared_dir() / f"{name}.catalogue.json", catalogue)
    print(f"[{name}] {len(ev):,} events, {ev.uid.nunique():,} users, {len(counts):,} titles, {len(known):,} known at the cutoff", flush=True)

    # Candidate users, in a seeded random order. Letterboxd: every user (60+ ratings each).
    uids = ev.uid.unique()
    rng.shuffle(uids)
    grouped = ev.groupby("uid", sort=False)
    picked: list[list[dict]] = [[] for _ in BUCKETS]
    for uid in uids:
        if all(len(p) >= PER_BUCKET for p in picked):
            break
        u = grouped.get_group(uid)
        if cutoff is not None:
            inp, targets, against = time_split(u, cutoff)
            rated_in = int((inp.kind == "rating").sum())
            b = bucket_of(len(inp))
        else:
            inp, targets, against = random_split(u, rng)
            # Round-robin over the buckets that still need users, then cut the input to that bucket's size.
            open_b = [i for i, p in enumerate(picked) if len(p) < PER_BUCKET]
            b = open_b[len(sum(picked, [])) % len(open_b)]
            size = LB_INPUT_SIZES[b]
            if size is not None and len(inp) > size:
                inp = inp.sample(n=size, random_state=rng)
                # Everything the cut left out is hidden too: a loved film the user has not told Potato about is a
                # hit if dealt, and a disliked one a miss. (No extra random draws, so the users and inputs are
                # the same as without this step.)
                kept = set(inp.key)
                rest = u.drop_duplicates("key")
                rest = rest[~rest.key.isin(kept)]
                targets = sorted(set(rest[rest.r >= POSITIVE].key))
                against = sorted(set(rest[rest.r < AGAINST].key))
            rated_in = int((inp.kind == "rating").sum())
        if b is None or len(picked[b]) >= PER_BUCKET or rated_in < MIN_RATED_INPUT or len(targets) == 0:
            continue
        picked[b].append({
            "datasetUid": int(uid),
            "bucket": BUCKET_NAMES[b],
            "input": [signal(r) for r in inp.itertuples()],
            "targets": targets,
            "against": against,
        })
    users = []
    for b, p in enumerate(picked):
        print(f"[{name}] bucket {BUCKET_NAMES[b]}: {len(p)} users", flush=True)
        for i, u in enumerate(p):
            u["group"] = "tune" if i % 2 == 0 else "heldout"
            users.append(u)
    for i, u in enumerate(users):
        u["id"] = f"{name[:2]}{i:04d}"
    write_json(prepared_dir() / f"{name}.users.json", {
        "dataset": name,
        "seed": SEED,
        "split": f"global time cutoff {CUTOFFS[name]}" if cutoff is not None else f"random, {int(HIDE_SHARE * 100)}% of positives and against-signals hidden; in the 10-20 and 20-50 buckets the input is cut to 15 or 35 signals and everything cut is hidden too",
        "preparedAt": datetime.now(timezone.utc).isoformat(),
        "gitHead": git_head(),
        "users": users,
    })

    # EASE trains on interactions that are never targets: every event of users outside the sample, sub-sampled for
    # memory, before the cutoff where there is one, plus the sampled users' input.
    sampled = {u["datasetUid"] for u in users}
    if name == "letterboxd":
        rest = load_letterboxd(set(int(x) for x in lb_uids[LB_CANDIDATES:LB_CANDIDATES + EASE_TRAIN_USERS[name]]))
    else:
        rest = ev[~ev.uid.isin(sampled)]
    if cutoff is not None:
        rest = rest[rest.t < cutoff]
    cap = EASE_TRAIN_USERS[name]
    others = rest.uid.unique()
    if cap is not None and len(others) > cap:
        keep = set(rng.choice(others, size=cap, replace=False).tolist())
        rest = rest[rest.uid.isin(keep)]
    train_uid = list(rest.uid.astype("int64"))
    train_key = list(rest.key)
    for i, u in enumerate(users):
        for sig in u["input"]:
            train_uid.append(-1 - i)  # sampled users get negative ids, apart from the dataset's own
            train_key.append(sig["k"])
    np.savez_compressed(prepared_dir() / f"{name}.train.npz", uid=np.array(train_uid, dtype=np.int64), key=np.array(train_key, dtype=str))
    print(f"[{name}] EASE training interactions: {len(train_key):,}", flush=True)


if __name__ == "__main__":
    for name in sys.argv[1:] or ["movielens", "trakt", "letterboxd"]:
        prepare(name)
