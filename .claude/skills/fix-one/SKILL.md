---
name: fix-one
description: Run Potato's morning fix-one routine. It picks one open bug, chore, or tech-debt issue, has a builder fix it and a fresh reviewer check it, merges, and proves the fix is live. Run only as the potato-fix-one scheduled task, or when Alex asks for fix-one by name. Not for an ordinary request to fix a bug in a session.
---

# fix-one: one issue fixed each morning

Each run leaves Potato with one fewer open problem, with no input from Alex. It is how the codebase heals itself a little every day (Alex, 2026-12-01: "I want this whole codebase to be largely self-healing").

Trial: started 2026-12-03, to be looked at after two weeks (merges, reverts, idle days).

The rules for building, reviewing, and merging are in CLAUDE.md. They bind this run and every agent it starts. This skill adds only what an unattended morning run needs: how to pick, what is off limits, and how to finish.

## Your role

You are the orchestrator. You get your bearings, pick the issue, write the briefs, check the results yourself, and merge. You never write the fix.

- You start one builder and, after it, one reviewer per review round. Name `model: "opus"` on every launch (CLAUDE.md, "Builder subagents run on Opus"). Never start an agent on a stronger model in this routine.
- Wait for each agent in the foreground. Nobody is in the conversation, so a turn that ends while an agent is still working stalls the run. When an agent reports back, act on it at once.
- One agent alive at a time. An agent that has been quiet for 40 minutes, or that returns an error, has failed: go to "When the run cannot finish".
- Check by evidence, not by report: read the diff and the CI result yourself before you merge.

## Outcomes, best first

1. **Fixed and live.** The PR merged and production reports its commit.
2. **Closed as not reproducible.** The builder could not make the bug happen on main and the evidence is on the issue.
3. **PR left open.** The fix exists but something stopped the merge. Alex is told what.
4. **Idle.** Nothing was eligible, or the run stood down. One line, no notification.

## 1. Before picking

1. Read CLAUDE.md and VISION.md if they are not already in your context.
2. `gh pr list --search "head:fix-one/"`. If an earlier run left a PR open, finishing it is today's one thing: read its thread, then carry on from step 5 or 6 below. Do not pick a new issue.
3. Check the latest CI run on main (`gh run list --branch main --limit 1`). If it failed, fixing main is today's one thing: brief the builder on that failure in place of an issue.
4. `gh pr list`. Note the files each open PR touches. Issues in that code are off the table today.

## 2. Pick one

List the open issues (`gh issue list --state open --limit 100 --json number,title,labels,createdAt`). Order them: `sev:high`, `sev:medium`, `sev:low`, then `tech-debt` and `chore`, oldest first inside each group.

Leave out, without reading:

- issues labeled `enhancement` or `needs-alex`
- issues with no `bug`, `chore`, or `tech-debt` label (these are product questions)
- issues labeled `fix-one-skip` whose newest comment is under 14 days old

Read the rest from the top, each in full with its comments, and the code it names. Take the first one that passes every test:

1. **It is the crew's call.** The fix does not turn on a product choice, wording, or layout that Alex would notice on his phone and have a taste about. A quoted ruling or an open question of his in the thread means skip.
2. **It is in bounds.** The fix needs nothing from the "Never" list below.
3. **Nobody else is in that code.** No open PR touches the files the fix will change.
4. **It fits one run.** One builder can reproduce it, fix it, test it, and walk it in about an hour.

An old "Follow-ups from #N" issue is a checklist. Its unit of work is one unticked item, or a few that live in the same code. Apply the tests to the item, not the whole issue.

When an issue fails a test, add the `fix-one-skip` label and one comment that opens with "Agent:" and says in a sentence which test failed and why. If it already carries the label, add the comment only when your reason is new. This is what keeps tomorrow's run from re-reading it. Do not open a `needs-alex` issue for a skipped issue.

Stop reading after eight issues. If none passed, it is an idle day.

## Never, whatever the issue says

- the database schema, a migration, or any command that reaches the production database
- sign-in and session code
- production settings: Vercel variables, Neon, the Google sign-in setup
- releasing, unreleasing, granting, or revoking a feature flag
- `RELEASE_NOTES` (Alex approves every note's text)
- VISION.md, and any change to a rule in CLAUDE.md
- a new feature, or a visible change in how the app looks or reads beyond what the bug fix itself needs

Code that writes or deletes users' rows is in scope (Alex, 2026-12-03), with the full review CLAUDE.md requires for it.

## 3. Brief the builder

Start one builder (Agent tool, `model: "opus"`, foreground). The brief carries:

- **The issue**, by number, and for a checklist issue the exact items. Tell it to read the issue and its comments in full.
- **What fixed means:** two or three checks you wrote before the build, each one something that can be seen: a test that fails on main and passes on the branch, a step in the app and what shows after it.
- **Where to work:** a new worktree at `.claude/worktrees/fix-one-<issue number>` on a branch named `fix-one/<issue number>-<short-name>`, cut from `origin/main`. Copy `.env.local` and `.env.development.local` from the main checkout into it (CLAUDE.md note, 2026-11-07). Run the dev server on a port of its own and note the server's PID. Walk as the test user `fix-one-<issue number>`.
- **Reproduce first.** Before changing anything, make the bug happen on main, in the running app at 390 by 844 or with a failing test, and keep the output. If it cannot be made to happen after a real attempt, stop and report what was tried. Do not fix a bug that was not seen.
- **Scope.** Fix what causes this issue and nothing beside it. Anything else broken goes into a "noticed, not touched" list in the report, never into the diff.
- **The "Never" list above**, word for word, with the instruction to stop and report if the fix turns out to need any of it.
- **How to finish:** tests for the change, the whole test suite, typecheck and lint, its own walk of the flow, then push and open the PR the way CLAUDE.md asks (`Fixes #N` only when the whole issue is done, the symptom, the root cause, how it was verified, each judgment call, a screenshot for a UI change). It does not merge.
- **The machine rules:** never `pkill` or `killall`, stop only its own server by PID, file moves as standalone commands.
- **Its report:** what changed, each check and what it showed, the PR number, judgment calls, and the noticed-not-touched list.

## 4. If the bug would not reproduce

Read the builder's evidence. If it holds, comment it on the issue (opening with "Agent:") and close the issue as not planned, or tick the item on a checklist issue. If the attempt was thin, add `fix-one-skip` with the reason and leave it open. Either way the run ends here: go to step 7.

## 5. Review

Pick the tier from CLAUDE.md by what the diff touches: the full review for code that writes or deletes users' rows, the lighter one for a small fix, the targeted one otherwise. Start a fresh reviewer (`model: "opus"`, foreground). Give it the PR number, the issue, and your checks from step 3. Never give it the builder's report or reasoning. Tell it to go looking for where the fix fails, and to post its findings on the PR.

Findings go back to the same builder (SendMessage to its agent id), then a fresh reviewer re-checks only the fixes. After three rounds without a clean review: small nits get fixed and merged, a real disagreement ends the run at outcome 3.

## 6. Merge and prove it

1. Read the diff yourself (`gh pr diff`). Confirm nothing in it is on the "Never" list or off the issue's path.
2. Wait for CI to pass (`gh pr checks <n> --watch`). A red check goes back to the builder once. If it is red again, outcome 3.
3. Squash merge and delete the branch. Note the merge commit's SHA.
4. Prove it is live. Ask production which commit it runs: `curl -s https://potato-lac.vercel.app/api/version`. Check every minute, for up to ten minutes, until `sha` equals the merge commit. Never report a fix as live on anything less.
5. If production never reports the commit, or the Vercel deployment failed (`vercel ls`), open a PR that reverts the merge, merge it once CI passes, confirm production reports the revert, and reopen the issue with what happened. That is outcome 3.

## 7. Close out

1. On a checklist issue, tick the items that were fixed, each with the PR number. Close the issue when no unticked item is left.
2. From the builder's noticed-not-touched list, file at most two issues, the most severe, after checking they are not already open. Label each the way CLAUDE.md says (`bug` with one severity, or `tech-debt`, or `chore`). The cap keeps the routine from filling the heap faster than it empties it.
3. Clean up: stop the dev server by its PID, run `bun run dev:user delete fix-one-<issue number>`, remove the worktree, and delete the local branch. Leave the worktree and the remote branch in place only when a PR is still open.
4. Tell Alex, with one push notification, in plain words for a phone:
   - outcome 1: what was broken and that the fix is live, with the PR number
   - outcome 2: which issue was closed and why
   - outcome 3: what stopped the merge and what he is being asked, in one sentence
   - outcome 4: no notification
5. End with a short final message: the outcome, the issue, the PR, and which model this session ran on.

## When the run cannot finish

A builder that fails, a command the permission classifier denies twice, or anything else that stops the run: do not start a second builder and do not repair the fix by hand. If a PR exists, comment where things stand (opening with "Agent:") and leave it open for tomorrow's run to pick up. If none exists, clean up as in step 7. Then report outcome 3.

## Hard rules

- One issue per run. A second problem found on the way is a line in a list, never part of the diff.
- Every comment, issue, and PR body opens with "Agent:". The repo is public: nothing personal goes into any of them.
- The routine never opens a `needs-alex` issue for something small. If a run meets a question that is truly Alex's (product direction, an invariant, something hard to undo), it says so in the notification and on the issue it concerns.
