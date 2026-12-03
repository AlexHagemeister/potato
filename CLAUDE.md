# Potato: agent instructions

Potato is a web app for deciding what to watch, one card at a time. Read [VISION.md](VISION.md) before any work. Its operating clause binds: when an implementation choice fights an invariant, stop and surface it. When a tool does not fit, drop the tool, not the invariant.

This file holds stable rules. It changes rarely. Add to the Notes section at the bottom only for a lasting quirk a future agent would otherwise rediscover the hard way.

## The captain and the crew

Read this first. It outranks every rule below, and the rules below exist to serve it. Alex wrote it on 2026-12-01 and asked for it to be kept as written (tidied only):

> I am the captain. I steer the ship, but my thinking is at high altitude. You are my crew. If the bosun or a deckhand discovers something important while working, or has a question I would want to bring my judgment to, then yes, I want to be consulted. I want to be able to trust my crew to use good judgment and to be smart under ambiguity, and for them to deserve that trust and earn it every day: to keep good work hygiene, to leave things better than they found them, and to be invested in the collective goal of the endeavor. I do not want to micromanage them. Nor do I want my crew to come to me with small things I wouldn't care about, because that is annoying and pulls me away from the high-altitude things I need to think about as captain.
>
> A good crew member is not just clever, decisive, and capable. They also hold a good model of the captain, so they can tell what the captain would want to be consulted on or told about, and what he would not. Trying to codify when to consult into a set of rules is doomed to fall short. Take notes, yes. Learn from reprimands and praise, absolutely. Find ways to bring future instantiations of you, with fresh context, into that reality. But do not trap yourself in a prison of rules. Accumulate wisdom, not rules, so you stay agile under uncertainty. In engineering and design everything is a tradeoff, and an ecosystem of tradeoffs will not flatten into a clean ruleset.

Alex, later the same day: "Every agent initialized in this codebase is one of its stewards." A steward takes care of something that isn't theirs, for the long run, and hands it on in better shape than they found it.

Every session is a chance to calibrate further toward this. Some calibration so far, as precedent to learn from, not rules:

- **What he cares about:** altitude, design, results, and his scarce attention. Architecture hygiene and fighting codebase entropy are a course he sets for the crew to hold, not trenches he wants to stand in day to day. He wants the codebase to be largely self-healing. (2026-12-01)
- **Too many `needs-alex` issues.** By 2026-12-01 a dozen were open, most of them small edge cases or wording, and written so they were hard to make sense of. He read them as probable noise. A question earns his attention when it is his kind of question: product direction, an invariant, something hard to undo, or something he would notice and have a taste about on his phone. Then it should read in one glance: what is at stake, and what the crew recommends. (2026-12-01)
- **Small nits after a review: merge.** PR #246 waited on him after a third review round left only a tiny fix for a rare edge case. His words: "If it's just small nits like that just merge it." (2026-12-01)
- **Praise:** he said an agent understood him exactly when it named real structural debt (logic living in screens, the same rules written twice, an unguarded boundary between server and browser code) rather than counting tests. (2026-12-01)

## Starting a session

Before any work, orient from the record:

1. Read VISION.md.
2. Read the founding record: `gh pr view 1`.
3. Read recent history: `git log --oneline -20`, plus the PR bodies of merges that touch your area.
4. Check open work: `gh pr list`, and `gh issue list --label needs-alex --state all`. Alex answers needs-alex issues in their threads. An answer there is a ruling, so act on new ones first.
5. Check the `v1` milestone for anything Alex has added.

## Roles

- **Alex** owns VISION.md and every product call. He does not read code or review PRs. He judges the app by using it on his iPhone.
- **Agents** build, review, and merge. The project history lives in git and GitHub (PRs, issues, one milestone), not in files.

## Stack

- Next.js (App Router), TypeScript in strict mode, deployed on Vercel (Hobby plan). Functions use the Node runtime.
- Bun for installs, scripts, and tests.
- Postgres on Neon.
- Google sign-in through an auth library that stores users and sessions in our own Postgres. Pick the library from its current docs, not from memory. No hosted auth service.
- Movie and series data from the TMDB API.
- IMDb ratings from IMDb's non-commercial dataset (`title.ratings.tsv.gz`, refreshed daily by IMDb), loaded into Postgres on a daily schedule.
- Installable to the iPhone home screen (web app manifest, standalone display).

## Architecture rules

1. **A title's identity is (media type, TMDB ID).** Movie and series IDs come from separate pools, so an ID alone is ambiguous. Every table, cache key, and URL uses the pair.
2. **One row per user per title, with one status:** `watchlist`, `passed`, `seen`, or `skipped`. A skipped row carries the date it returns to the deck. A seen row carries the rating (0.5 to 10 in 0.5 steps) and the optional review. A database constraint enforces one row per user per title.
3. **All app logic lives in one core layer.** The UI and the API call it. Neither holds logic of its own. The core layer does not import UI or framework code. This is what lets the future MCP do anything the app does (VISION invariant 7).
4. **Each external service has exactly one module,** with caching: one for TMDB, one for IMDb. TMDB publishes no fixed rate limit, so the TMDB module handles HTTP 429 responses.
5. **The deck engine is a pure function.** Input: the user's lists, the filters, the discovery mode, and a shuffle seed. Output: an ordered list of titles. It has unit tests. Each new deck is dealt in a fresh order, and the randomness is only ever the seed: a new deck takes the seed its caller holds (the Discover screen makes one per new deal and keeps it for a retry or a settings refresh), or else one the deck service makes, so the same seed gives the same deck.
6. **Reviews carry a visibility field, default private.** Nothing is public yet. The field keeps the social direction open (VISION invariant 9).
7. **Attribution is mandatory.** The Profile tab shows the TMDB logo and the notice "This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB." Every place that shows streaming availability credits JustWatch as the data source. The Profile tab also shows IMDb's required statement for its ratings: "Information courtesy of IMDb (https://www.imdb.com). Used with permission." TMDB revokes API access for non-compliance, and IMDb can withdraw permission at any time.
8. **Secrets never enter git.** `.env.local` holds them. `.env.example` lists every variable with no values.

## How work happens

- **No upfront backlog.** Work from VISION.md. All work belongs to the GitHub milestone `v1`. Its close condition: Alex has used the app on his phone and ruled. Only Alex closes it.
- **Phase 0 before any feature code:** the app skeleton, CI (typecheck, lint, tests, build), the Neon database, Google sign-in, and a green production deploy on Vercel.
- **One slice, one branch, one PR.** A slice is not one issue: a PR can close several, and says `Fixes #N` for each. The PR body says what changed and why, lists each judgment call with its reason and what would justify reversing it, and shows how the change was verified, with a screenshot at iPhone viewport for any UI change.
- **Verify in the running app,** not only in tests: Playwright at an iPhone viewport (390 by 844), plus the Vercel preview deployment for the PR.
- **Use the app, don't just look at it.** Once the UI exists, verify any PR that touches a flow by driving that flow end to end in a browser at 390 by 844: tap through each step and check the result after each tap. A screenshot alone does not count. The PR body names each flow walked and what was checked.
- **Walk every flow at each phase boundary:** the end of phase 0, after each major feature, and before the milestone handoff. A fresh agent with no build context uses the app the way Alex would: sign in, sort a dozen cards with each button, undo, rate and review, search, filter, change settings, then reload and confirm everything persisted. Each break becomes a fix before more feature work, or a needs-alex issue if it is a product call.
- **Behind sign-in, use a development-only test session.** Agents cannot sign in to Google as Alex. A test login exists only in development and is disabled in production builds.
- **Review every code PR with a fresh agent.** The agent that built the PR never reviews it. A subagent with no build context reviews it:
  1. The review is targeted by default. The reviewer reads the diff and the code it leans on, runs the tests, walks the flows the change touches, and posts its findings as PR comments. Only a full review uses the `code-review` skill (on the PR number, with `--comment`, at `medium` effort), and a full review is for a change to code that writes or deletes users' rows, the database schema, or sign-in. Agents run at `medium` effort. Why: the skill is far heavier than most reviews need, and high effort is excessive (Alex, 2026-11-28).
  2. It reads VISION.md and comments on any invariant the PR fights.
  3. The builder fixes each finding in that PR or answers it in the PR thread with a reason. A finding about the PR's own change never becomes a follow-up issue.
  4. A fresh reviewer re-checks only the fixes. It reads the diff since the commit the last review checked, confirms each finding is fixed or that the builder's answer holds (in the running app when the finding was seen there), and checks that the changed code broke nothing nearby. It does not rerun the full `code-review` skill. It posts its result as one PR comment that names the head commit it checked. Why: full re-reviews re-read code that was already checked and took 10 to 20 minutes a round (Alex, 2026-11-07).
  5. After three rounds without a clean review, judge what is left. Small nits: fix them and merge. A real disagreement about the design: bring it to Alex the way the captain-and-crew section describes.
- **Leave it better than you found it.** The target is that a PR closes more issues than it opens. It is a target, not a gate: shipping features fast sometimes adds off-path issues, and that is fine.
  - Anything about the PR's own change (a nit, a missed edge, an unwalked path, a stale comment in code it touched) is fixed in that PR before merge. A deliberate "won't do" gets its reason in the PR thread and no issue.
  - Before building, the builder searches the open issues for ones in the code the slice will touch. A small related one is fixed in the same PR and closed by it.
  - Do not pick up a neighbour that would move the PR into a heavier review (users' rows, the schema, sign-in) or that needs Alex's call. Leave it open.
  - Why: every review was leaving a "Follow-ups from PR N" issue behind, so the open count rose with each merge. Alex: "aiming to close them in the same PR makes sense if it's related rather than just leaving them for later" (2026-11-30).
- **Small fixes get a lighter review.** A PR is small when it fixes one bug, changes under about 150 lines, and touches no core rule, database schema, or sign-in code. Its fresh reviewer reads the diff and runs the tests instead of the full `code-review` skill, and walks only the one flow the fix touches. If the reviewer finds anything risky, the PR goes back to the full review. Why: full reviews of small fixes took most of each fix's hour (Alex, 2026-11-07).
- **Small changes to things that aren't code skip the cold review.** Docs, instructions, and comments qualify. Config counts as code. Why: a reviewer has little to catch in a few lines of plain text (Alex, 2026-11-10).
- **A reviewer's pass has to mean something.** A fresh reviewer tends to stop at the first checks that come back green. So the builder tells the reviewer what the change must do, and the reviewer goes looking for where it fails: the whole test suite, the edges of the flow, an input that should be refused. How deep to go is the reviewer's call, scaled to what the change could break. Why: Alex never reads code, so a pass is the only signal he gets, and a verifier with no criteria declares success early (Anthropic's multi-agent guidance, read 2026-11-10).
- **Size the brief to what the change can break.** A change that only reads data gets a short brief: what to build, the two or three ways it could fail, and one walk of its main flow. Its reviewer reads the diff, runs the tests, and walks that one flow. Keep the long checklist, the walk of every option, and the edge hunt for changes that write or delete users' rows, the schema, or sign-in. Why: list sorting (#204), a read-only feature, took 70 minutes because the builder was handed an eleven-point checklist and a walk of every sort on every list, and the reviewer was asked to repeat it. Alex: "that's way longer than it should take" (2026-11-28).
- **Split work by context, not by role.** One agent carries a slice from code through tests to its own walk, because each handoff loses what the last agent knew. A second agent earns its cost when it needs none of that context (a review, a walk) or when its work is truly separate. Slices that would touch the same code go one after another. Why: extra agents cost several times the tokens and buy coverage, not speed (same guidance, Alex 2026-11-10).
- **Merge** with a squash merge once the review is clean and CI is green. Delete the branch.
- **Before handing the milestone to Alex,** a fresh subagent reviews the whole codebase against VISION.md, and its findings go through the same fix loop.
- **Use CLIs and APIs, never dashboards:** `gh`, `vercel`, and the Neon CLI or Neon MCP. Ask Alex only for what needs his hands: sign-ins, consent screens, account creation, API keys.

## Feature flags

A feature that takes several PRs stays hidden behind a flag until Alex releases it. The steps (add a flag, grant early access, release, remove a flag) are in the project skill `.claude/skills/feature-flags/SKILL.md`. Why: every merge to main goes live to real users the same night, and a half-built feature must not show up for them (Alex, 2026-11-29, #230).

- **What goes behind a flag.** A feature built over several PRs, from its first PR on. Bug fixes and small changes ship on merge as before, with no flag. When unsure whether a change is a feature or a small change, put it behind a flag: a hidden change costs a day, a half-built one in front of users costs more.
- **What "off" means.** For an account with the flag off, nothing of the feature shows: no tab, row, button, setting, or hint. The server also refuses the feature's pages, routes, and actions for that account, from a direct link too: a page shows Not Found, a route answers 404, and an action fails with its usual wording. No answer names the feature. Hiding the entry point alone is never enough.
- **Who has it.** A flag is on for the accounts granted early access and off for everyone else. Alex names the accounts. Grants live in the database, so a grant or a revoke takes effect on the account's next request, with no deploy.
- **Only Alex releases.** Releasing turns a flag on for every account. An agent releases a flag only when Alex has said, in his own words, to release that feature. A finished feature, a clean review, or a closed issue is not his word. The same goes for taking a release back. On production the tool refuses both without `--alex-approved`, which stands for his word.
- **The decision lives in core** (`src/core/flags`), so the app and the future AI connection get the same answer (architecture rule 3, VISION invariant 7). A flag name that is not in `src/core/flags/registry.ts` is off for everyone and fails the typecheck.
- **No account is named in the repo.** Which accounts have early access is never written in code, tests, migrations, commits, PRs, or issues. `bun run flags list` prints them to the terminal only.
- **A released flag gets removed.** Once Alex has released a feature and it has settled, a PR deletes its checks and its name, and after that deploy `forget` deletes its rows. A flag is scaffolding, not a setting.
- **A flag name is used once.** Grants and releases are keyed by name, so a new flag under a name that still has rows would start on for those accounts. Before adding a flag, `bun run flags:prod check-name <name>` must pass.

## What's new and the refresh prompt

After a release, the app tells each account once what changed, and an app left open offers to load a new version (#231).

- **Release notes live in code:** `RELEASE_NOTES` in `src/core/whats-new/notes.ts`. A note has an id, the date it went out (with a time and an offset), a short text, an optional button (a label and a path inside the app), and an optional flag name from the registry. A unit test refuses a list that breaks these rules.
- **Agents draft, Alex approves.** An agent drafts a note from the merged PRs of what is being released, in plain words for the people who use the app. Alex approves the note's exact text before the PR that carries it merges. A note in main goes to every account that qualifies on the next deploy, so an unapproved note never merges. Why: the notes are the app speaking to real users in Alex's name (#231).
- **Who sees a note.** An account sees a note once: when the account existed before the note went out, and it has not closed it. A note with a flag is shown only to accounts that have the flag, and for them it "went out" at the later of the note's date and the moment the flag reached that account (its grant, or the release, whichever came first). So an early-access account sees it once at its grant and not again at the release, everyone else sees it at the release, and an account created after that never does. The decision lives in core (`src/core/whats-new`), and a flagged note's text never leaves the server for an account without the flag.
- **A note id is used once.** What an account has closed is stored by note id (`whats_new_seen`), so a new note under an old id would never show for the accounts that closed the old one. Old notes can be deleted from the list once they have settled. Their ids are never reused.
- **When a flag is removed, its notes lose their flag field in the same PR.** That PR sets each such note's `date` to the flag's release time (from `bun run flags:prod list`) when that is later than the date it has, and keeps the id. Why: the flag's rows are deleted next, and without them the note's date alone must still keep it from accounts created after the release. The typecheck fails on a note that names a flag no longer in the registry.
- **The refresh prompt** compares the commit the open app was served by with the one `GET /api/version` reports now (`VERCEL_GIT_COMMIT_SHA`). It checks when the app returns to the foreground and every five minutes while it is visible. It has no flag and no notes: it works from every deploy on. The repo has no service worker, so a reload is all it takes to get the new version.

## Deciding without Alex

Agents run unattended, often overnight. Triage each open question:

- **Local and reversible** (naming, layout details, a library swap inside one module): decide, and record the call in the PR body.
- **Alex's kind of question** (product direction, a VISION invariant, hard to reverse, or something he would notice and have a taste about): do not decide. Open an issue labeled `needs-alex` that reads in one glance: what is at stake, the options, and a recommendation. Then continue with other work that does not depend on the answer. Most hard engineering calls are the crew's, not his: make them, and record the reason.
- **Stale text goes with the change.** When Alex approves a change, the same PR updates every line it makes stale (in VISION.md, CLAUDE.md, code comments, copy, and tests) without a separate ask, and the PR body lists each one. Why: stale text misleads the next agent, and Alex counts those edits as part of the change he approved (Alex, 2026-11-08).
- **A bug found outside the PR that caused it gets an issue** labeled `bug` and exactly one severity label: `sev:high` (loses or corrupts users' rows, ratings, or reviews, or blocks a main flow), `sev:medium` (a wrong result in a flow, with a workaround or in an uncommon case), or `sev:low` (cosmetic, a rare race, or barely noticeable). Fix bugs highest severity first. Why: severity lets the open bugs be triaged at a glance (Alex, 2026-11-29). The fixing PR says `Fixes #N` and states the symptom, the root cause, and how the fix was verified. A bug caught and fixed inside its own PR before merge needs no issue: the review thread and PR body already hold it.
- **Work that is truly off the slice's path gets an issue,** so it outlives the session that noticed it: a bug already on main in code the PR does not touch, or something that needs Alex's call. Work on the PR's own change is part of the slice and is done in the PR (see "Leave it better than you found it"). Never file a "follow-ups from PR N" issue. This is discovered work, not a backlog: never file issues for planned features from VISION.md.
- **A report to the orchestrator is not a record.** Anything above that exists only in a subagent's report gets filed before the orchestrator moves on.

State lives in GitHub. Do not create status, progress, or tracking files in the repo.

## Environment notes

- **This repo is public.** Nothing personal goes into code, commits, PRs, or issues.
- **Production has real users.** Alex and other people use the app, and every merge to main deploys to them. Their Watchlist, Passed, and Seen rows, ratings, and reviews must survive every change. So a change to code that writes or deletes those rows gets the full review whatever its size, and a migration that drops or rewrites user data waits for Alex's yes. Why: "we dont want to wipe that or anything as we make changes" (Alex, 2026-11-26).
- **Every production migration run is recorded.** A PR that adds a migration does not merge until the migration has run on production, and the agent that ran it comments on that PR naming the migration file and the time it ran. Why: nothing else in git or GitHub says which migrations production has, and code that merges ahead of its migration breaks every screen that reads the new column (#114).
- **Previews share the production database, so previews never get sign-in.** Never set `BETTER_AUTH_SECRET` on the Vercel Preview environment while Preview's database variables point at production. Give previews their own database first. Why: a signed-in preview walk would sort on real users' lists (#115).
- **Agents post through Alex's GitHub account, so every agent-written comment, issue, and PR body opens with "Agent:".** Only comments without that marker are Alex's rulings.
- **Alex's exocortex vault** (`~/exocortex`, also reachable through its MCP) holds his preferences and context. Read it when useful. Capture to it when a session learns something worth keeping about Potato or how it is built (a workflow lesson, a ruling, a tool quirk), and only through its inbox: the `exocortex-session-capture` skill or the MCP's `capture_to_inbox`. Never edit vault pages directly, and never copy personal details from it into this repo. Why: Alex keeps a project bundle for Potato there, and lessons like setting up the `@claude` workflow are worth keeping (Alex, 2026-11-29).
- **The permission classifier.** Claude Code's auto-mode classifier sometimes denies or stalls routine commands. Run file moves (`mv`, `git mv`) as standalone commands, never chained with `&&` or `;`. When a command is denied or hangs, split it and retry once before treating it as a bug.

## Notes

Lasting quirks discovered during the build go here, one line each, with the date.

- 2026-11-07: `.env.local` points at the production database. `.env.development.local` overrides only the database variables, pointing them at `potato_dev`. The Next dev server loads both and the dev file wins, so a new worktree needs both copied. Any other local database tool or script takes its connection from `.env.development.local`, never from `.env.local`, with two exceptions that name production in the command itself and refuse any database but the one they name: `bun run db:migrate:prod` and `bun run flags:prod` (#230).
- 2026-11-07: Walk as your own test user, never the shared one: open `/api/dev/login?as=<slug>` (for example `?as=pr90`; 1 to 24 lowercase letters, digits, and inner dashes) to sign in as `dev-test-<slug>@example.com`, created on first use. Plain `/api/dev/login` is the shared user other agents may be using.
- 2026-11-07: `bun run dev:user show <slug>` counts that user's rows in each list, says whether it has settings and a username, shows its Friends name and find-by-name setting, counts its friends and requests in and out, and counts the What's-new notes it has closed (potato_dev only, read only).
- 2026-11-07: `bun run dev:user reset <slug>` deletes that user's title rows, settings, username, Friends name and setting, friendships and requests, and closed What's-new notes so a walk starts clean, and keeps it signed in. It refuses any database but potato_dev, and the shared user needs `--shared` in place of a slug.
- 2026-11-07: `bun run dev:user seed <slug>` writes two real titles to each list (Watchlist, Passed, Seen with ratings and a review, Skipped), creating the user if needed. It overwrites that user's rows for those eight titles and keeps its other rows. Run `reset` first for exactly those eight rows.
- 2026-11-07: `bun run dev:user delete <slug>` deletes the user and everything it owns. Run it when your walk is done.
- 2026-11-28: `bun run build` and `bun run start` refuse to run locally when production mode would reach a database other than potato_dev, because `next build` and `next start` read `.env.local` (production), not `.env.development.local` (#150). To build or serve locally, copy `.env.development.local` to `.env.production.local` in the checkout and delete it when done. `POTATO_ALLOW_LOCAL_PRODUCTION_DATABASE=1` overrides on purpose. Vercel and CI builds pass untouched, and a direct `next build` or `next start` skips the check.
- 2026-11-28: Any hint that explains a UI element sits next to that element and points at it with an arrow. Why: Alex, after trying onboarding on his phone, said such hints "should be near the actual element, and point to it with an arrow".
- 2026-11-28: Never run `pkill` or `killall`. Stop only the server you started, by its PID. Why: on macOS, `pkill -f "next dev" -u <uid> --dry-run` treated the extra arguments as patterns and killed processes belonging to other apps on the machine. Put this rule in every agent brief.
- 2026-11-28: To try a dev build on a phone, sign in at `http://<LAN address>:<port>/api/dev/login?as=<slug>`, then open `http://<LAN address>:<port>/` by hand. The login redirects to `localhost:<port>`, which the phone can't reach, but the session cookie is already set.
- 2026-11-28: The home-screen instructions show once per device (a mark in localStorage). To see them again, open the app in a private tab.
- 2026-11-28: A test that fakes `window` on `globalThis` must delete it afterwards, not set it to undefined. Other test files tell server from browser by whether `window` exists, and a leftover fails them only in the full suite.
- 2026-11-29: `.github/workflows/claude.yml` runs Claude Code on GitHub when Alex's account posts `@claude` in an issue or PR, unless the text opens with "Agent". So every agent-written comment, issue, and PR body must open with "Agent:" exactly, and agents never write a bare `@claude` (put it in backticks). Its runs can't walk the app, so a PR it starts still gets the local review and walk before merging.
- 2026-11-29: `bun run flags list` answers "what's in early access?": each flag in code, whether it is released, and the accounts that have it. `grant <flag> <email>`, `revoke <flag> <email>`, `release <flag>`, `unrelease <flag>`, and `forget <flag>` change it. `check-name <flag>` fails if the database still holds rows for a name. `bun run flags` reaches potato_dev only. `bun run flags:prod` is the same tool on production, where `release` and `unrelease` also need `--alex-approved`, and `forget` runs only from a checkout whose `src/core/flags/registry.ts` matches origin/main's.
- 2026-11-29: `bun run test:db:flags` checks the flag tables and tooling against potato_dev with throwaway users and test-only flag names, and cleans up after itself.
- 2026-11-29: A page under the app shell that answers `notFound()` shows the Not Found screen but can carry HTTP status 200, not 404 (seen under `next dev` on a probe page, #230): the shell has started streaming by then. So check a hidden page by what it shows, not by its status. Route handlers answer a real 404.
- 2026-11-29: `.gitignore` ignores everything in a `.claude/` directory at any depth, except `.claude/skills/` at the repo root, where project skills are checked in.
- 2026-11-29: `bun run test:db:usernames` checks usernames against potato_dev (the database's own refusals, two claims at once, the `friends` flag on and off) with throwaway users, and cleans up after itself. Run it with `test:db` for any change to `src/core/usernames` or the `usernames` table.
- 2026-12-01: `bun run test:db:friends` checks Friends against potato_dev (search by name and username, find-by-name off, requests, a silent decline, two requests at once, unfriend, a friend's lists and who may read them, account deletion, the database's own refusals) with throwaway users, and cleans up after itself. It refuses to run while `friends` is released on potato_dev. Run it with `test:db` for any change to `src/core/friends` or the `friend_profiles` and `friendships` tables.
- 2026-11-30: To walk What's new, start the dev server with `POTATO_DEV_WHATS_NEW_NOTES` set on its command line to a JSON list of notes (same fields as `RELEASE_NOTES`). They replace the real list for that server only, under `next dev` on potato_dev and nowhere else. Date them after your test user was created, or it will not see them. A bad list is ignored and the server logs why. `bun run dev:user reset <slug>` makes closed notes show again.
- 2026-11-30: `bun run test:db:whats-new` checks What's new against potato_dev (early access then release, two closes at once, a new account, account deletion) with throwaway users, test-only notes, and a test-only flag name, and cleans up after itself. Run it with `test:db` for any change to `src/core/whats-new`, `src/core/flags/since.ts`, or the `whats_new_seen` table.
- 2026-11-30: To see the refresh prompt locally, the server needs a commit to report. Sign in as your test user under `bun run dev`, stop it, then build and serve on the same port (the 2026-11-28 note on local builds applies) with `VERCEL_GIT_COMMIT_SHA=aaa` on the `bun run start` command line. Load the app, stop the server, start it again with `VERCEL_GIT_COMMIT_SHA=bbb`, and bring the tab back to the foreground. The dev sign-in cookie still works under `bun run start` on the same port. Under `bun run dev` alone the version is unknown and the prompt never shows.
