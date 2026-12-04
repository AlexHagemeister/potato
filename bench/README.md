# The For You bench

An offline test-and-tune bench for For You (issue #284). It scores any ranker on
hide-and-find over public ratings datasets and on real accounts, and drives a
Bayesian tuner over a ranker's settings. Every later For You PR is judged on it.

It reads data only. Nothing here runs in the app, and nothing it reads or
derives goes into git or any database.

## The bar for "clearly better" (written before the new ranker runs)

Orchestrator's call, recorded here on 2026-12-04, before any new ranker is
scored. On each dataset's **held-out users**, in the **as-dealt** view, a new
For You is clearly better only if all three hold:

1. Its recall@20 is at least **25% above** the better of today's For You and
   Popular (relative).
2. The paired bootstrap 95% interval of that difference excludes zero.
3. Its **miss ratio** is no higher than that baseline's. The miss ratio is
   the share of a deck's hidden hits that are against-signals: among the top
   20 titles that are any hidden title (a target or an against-signal), the
   share that are against-signals. It is **pooled**: each ranker's
   against-hits summed over every held-out user, over its hidden hits summed
   the same way, with the two rankers' ratios bootstrapped together by user.
   The condition fails only when the 95% interval of candidate minus baseline
   lies wholly above zero.

Pooling replaced a per-user ratio paired over users where both decks hit
something hidden (the #311 re-check, applied in the ranker PR). That version
never checked the users the baseline hits nothing for, which on MovieLens was
about half a candidate's users and on Trakt about three quarters.

Condition 3 is the orchestrator's call, changed on 2026-12-04 from "a pass
rate@20 no higher". The reason: offline, an against-signal is a title the
person chose to watch and then rated low, so it is still close to their taste.
A ranker that finds more of what someone watches finds more of those too, so
an absolute pass rate penalises exactly the rankers we want. The absolute pass
rate is still reported.

`bench:eval` prints each dataset's baseline and target, then a verdict for every
other ranker it ran: PASS, FAIL, or INVALID. `clearsBar` in `src/metrics.ts` is
the check, and `evaluateBar` in `src/report.ts` applies it, pairing users by
id. A run where any user's deal failed or the tape missed a request, in the
candidate, the baseline or anywhere in the dataset's run, is INVALID: a failed
deal scores no hidden hits, which would hide a worse miss ratio. EASE gets a
verdict too, labelled as the ceiling.

## Setup

Python 3.12 and [uv](https://docs.astral.sh/uv/):

```sh
uv venv bench/.venv
uv pip install --python bench/.venv/bin/python -r bench/requirements.txt
```

The venv is git-ignored. Data lives in `~/potato-bench-data` (or
`POTATO_BENCH_DATA`); the bench refuses a data directory inside the repo.

Download the raw files there (data files only, never code from a dataset):

- `letterboxd/films.parquet`, `letterboxd/ratings.parquet` from
  `titouann/letterboxd-140M-movies-ratings-2026` on Hugging Face (0.5 GB, CC BY-NC 4.0).
- `trakt/train-0000{0,1}-of-00002.parquet` from `jahb57/trakt_users_12k` (0.2 GB).
  `bench:prepare` reads it without the username column and writes
  `trakt/stripped.parquet`; delete the raw files afterwards.
- `movielens/ml-32m.zip` from https://files.grouplens.org/datasets/movielens/ml-32m.zip
  (0.24 GB, research use only), unzipped into `movielens/raw/`.

## Running it

```sh
bun run bench:prepare          # sample users and split them (about 10 minutes)
bun run bench:ease             # train the EASE ceiling (a few minutes per dataset)
bun run bench:fetch            # record TMDB answers (decks, then title records); resumable
bun run bench:fetch titles     # again after bench:ease, for EASE's titles
bun run bench:eval             # score every baseline, print and save the report
bun run bench:tune -- --ranker dummy --dataset letterboxd --trials 100
bun run bench:accounts:prod    # real accounts, read only, terminal output only
```

**Held-out discipline.** Look at held-out users once, at the end, after the
settings are chosen (#284). For every development run, use
`bench:eval --groups=tune` (the bar check it prints is labelled as on tuning
users, not the bar) and `bench:tune` without `--heldout`. `--fixed='{"balance":0}'`
holds settings fixed through a tuning run, for a variant.

`bun run bench:diagnose` prints, for the new ranker's shortlisted candidates
of tuning users, how well each part of its score (votes, each kind of detail,
quality, popularity) separates hidden positives from the rest: an AUC per
feature and an L2 logistic regression's coefficients. A diagnostic only; it
sets no weight.

Further `bench:fetch` phases record what a taste-profile ranker will read:
`profile` (records and recommendations for users' input titles, capped per user)
and `discover` (discover pages by each user's most frequent people, keywords,
networks and companies). `foryou` records everything the new For You reads:
every input title's record, page 1 of each voter's recommendations, the
planned discover and credits lookups, and the shortlist's records, with and
without discover. What it reads is fixed by the user and `PLAN_PARAMS`, never
by the tuned settings, so one pass covers every tuning trial. `--dry` counts
what is missing without asking TMDB.

## TMDB answers: the tape

The bench runs the app's own code (the deck service and the TMDB client in
`src/core`) with a fetch that answers from a recording on disk,
`tmdb-tape/tape.sqlite` in the data directory. `bench:fetch` records it by
running the same deals live; `bench:eval` and `bench:serve` replay it and never
reach TMDB (a miss throws and is counted in the report). Requests are throttled
to 25 a second and back off on HTTP 429.

**TMDB's terms allow caching for at most 6 months.** The tape records its first
recording date, and the bench refuses a tape older than 170 days. Delete
`tmdb-tape/` by then, or record afresh.

## Datasets, users and splits

| | Letterboxd | Trakt | MovieLens 32M |
|---|---|---|---|
| Role | main movie tuning set | series, Watchlist | standard benchmark |
| Titles | movies | movies and series | movies |
| Split | random (no timestamps) | global time cutoff 2025-01-01 | global time cutoff 2021-01-01 |

- **Scale.** Ratings go on Potato's 10-point scale (stars times 2). A
  **positive** is a rating of 8 or more, or a Watchlist add (Trakt). An
  **against-signal** is a rating under 5.
- **Time splits** (Ji et al. 2020, https://arxiv.org/abs/2010.11060). Input is
  everything before the cutoff. Hidden positives and against-signals are what
  came after, minus titles already in the input. A title both rated and
  watchlisted before the cutoff is one Seen row with its latest rating, as in
  Potato, whatever order the two came in.
- **Letterboxd** has no timestamps, so its split is random: 20% of each user's
  positives and against-signals are hidden, seeded.
- **Users.** Up to 200 per profile-size bucket (10 to 19, 20 to 49, 50 or more
  input signals) per dataset, seeded, each needing at least 10 ratings in its
  input (For You's unlock) and one hidden positive. Every user is assigned to
  tuning or held-out up front, alternately within its bucket.
- **Small profiles on Letterboxd.** Its users all have 60+ ratings, so a user
  in the 10-20 or 20-50 bucket has its input cut to 15 or 35 signals (a seeded
  random subset). Small profiles are what Potato accounts look like. The
  positives and against-signals the cut leaves out are hidden too, so a small
  profile has more to find than a large one.
- **Trakt time split caveat.** Some Trakt users imported their history in bulk:
  17% of sampled-eligible users have over half their post-cutoff events on one
  day. Their split is closer to random than to time.
- **Simulated Potato rows.** A rating becomes a Seen row with that rating, a
  Watchlist add a Watchlist row. Datasets have no Passes; rankers that read
  Passes treat ratings under 5 as their stand-in.

## Rankers

A ranker is a function from one user, a context and a params object to a deck.
They live in `src/rankers/index.ts`. The user a ranker gets is `{ id, input }`
only (`rankerView` in `src/data.ts`), never the hidden titles. The context
carries no dataset counts, which include hidden events: only whether the
dataset held a title at its cutoff (`known`). A ranker that needs dataset
popularity should build it from the EASE training interactions, which hold
nothing hidden.

- `for_you_today`: the app's own `getDeck` in For You mode, unchanged: the top
  5 rated Seen titles, TMDB recommendations, the page shuffle and the deck
  shuffle. It is scored on the average over 4 shuffle seeds. The same seed also
  breaks ties among equally rated seed titles (the app breaks them by most
  recently changed, which a dataset without times lacks).
- `popular`: the app's own `getDeck` in Popular mode, same 4 seeds.
- `ease`: the ceiling. EASE (Steck 2019, https://arxiv.org/abs/1905.03375)
  trained on the dataset's own ratings only, no TMDB data, never shipped. It
  trains on other users' interactions (before the cutoff, where there is one)
  and the sampled users' input, over the 12,000 to 15,000 most-rated titles.
  Its L2 weight is picked on the tuning users from 300 to 300,000. In the
  first runs its top 20 were all head titles, so its tail recall is 0.
- `dummy`: a stand-in with two settings that proves the tuning loop. Not a
  candidate.
- `for_you_new`: the new For You (`src/core/for-you`) at `FOR_YOU_PARAMS`, fed
  from the tape by `src/rankers/for-you.ts` the way the app's service will feed
  it from its caches. Scored on the average over 4 deal seeds, like today's.
  Its variants run through the same harness: `fy_votes_only`,
  `fy_profile_only`, `fy_recs_only` (no discover), `fy_soft_caps` (no hard
  caps), `fy_fame` (a fame penalty, which the tuner set to 0), `fy_untuned`
  (the hand-set values before tuning), and ablations `fy_no_profile` (every
  detail weight 0), `fy_no_against`,
  `fy_no_watchlist`, `fy_no_quality` and `fy_no_<detail>` for each kind of
  detail. IMDb ratings are
  not in the bench data, so its quality term reads TMDB's vote average and
  count instead, through the same interface the app fills with IMDb.

Movie-only datasets deal movie-only decks (the media-type filter), or Popular
would spend half its cards on series. Decks run as country US with no
services and no other filter. Title details are built from the list summary
(For You and Popular never read details to pick or order titles), so the bench
skips the app's details lookups.

## Two views of a deck

TMDB rankers deal titles a dataset has never heard of, which can never be hits.

- **As dealt**: the first deck page, exactly as the app deals it. The bar is
  set in this view.
- **Catalogue only**: the first 20 dealt titles the dataset held at its cutoff
  (any rating before it, for MovieLens and Trakt; every listed film, for
  Letterboxd), paging on through the deck (at most 6 calls). Membership comes
  from before the cutoff so this view cannot learn which titles people will
  come to rate. EASE only ranks its own item set, so this is the view to
  compare it in.

## Metrics

Per user on the top 20, averaged over shuffle seeds, then over users with a
bootstrap 95% interval (1,000 rounds over users). Differences between rankers
are paired: both are resampled on the same users.

- **recall@20**: hidden positives found, over min(20, hidden positives). Full
  catalogue, no sampled negatives (Krichene and Rendle 2020).
- **NDCG@20**, binary relevance.
- **pass rate@20**: share of the deck that is hidden against-signals, over users
  who hid any. Reported, not part of the bar.
- **miss ratio**: against-signals over all hidden titles in the deck, over
  users whose deck hits any. Condition 3 of the bar.
- **tail recall@20**: recall over hidden positives outside the dataset's 10%
  most-rated titles.
- **Variety**: largest share of one TMDB collection, largest share of one genre,
  intra-list diversity (mean pairwise genre Jaccard distance), mean ln(1 + TMDB
  popularity), share in the dataset's head, catalogue coverage (distinct titles
  dealt across users).
- **Variety checks** (the builder's call, `VARIETY` in `src/metrics.ts`; issue
  #284 asks for checks but sets no thresholds): a deck of 10 or more titles
  fails if more than 3 come from one collection or more than 80% share a genre.
  The tuning objective is recall@20 with a failing deck scoring 0. Fame is not
  a check: #284 lists the fame penalty apart from variety, as a ranker setting
  to tune, so head share is reported beside the checks instead. (A head check
  would also reward dealing titles a dataset does not know, since those never
  count as head.)

## Tuning

`bench:serve` loads a dataset and the tape once and answers one JSON request per
line (ranker, params, dataset, group, view) with the metrics. `bench:tune` runs
Optuna's TPE sampler against it on the tuning users, rounds the best settings to
coarse steps, and scores them once on the held-out users. A ranker's search
space is `SPACES` in `py/tune.py`.

## Real accounts

`bench:accounts:prod` reads `title_status` from production in one READ ONLY
transaction, after checking the database name in the env file and over the
connection. Per account it hides the most recent 20% of positives and of
ratings under 5, and scores today's For You and Popular. It prints per-account
numbers to the terminal only, as "account 1, 2, ..." in a shuffled order, with
no email, name or id. Only the aggregates may be shared.
