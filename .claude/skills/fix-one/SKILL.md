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

- You start one builder and, after it, one reviewer per review round, on the model CLAUDE.md names for builders and reviewers. Set it on every launch. Never start an agent on a stronger model in this routine.
- One agent alive at a time, and its hand-back is the only signal that it is done. Agent launches come back in the background on this machine whatever the launch asks for. So after a launch, do nothing that moves the run forward until that agent's report arrives: no reviewer because the PR has appeared, no merge because the review comment has appeared. An agent that has opened its PR or posted its comment is often still walking or cleaning up. Do not poll GitHub while you wait. When the report arrives, act on it at once. (Why: the first run started the reviewer while the builder was still walking, so two dev servers ran in one worktree, and the second merged before the reviewer had reported, 2026-12-03.)
- An agent that returns an error has failed: go to "When the run cannot finish".
- The whole run has three hours. Note the time when you start (`date`), and check it at each numbered step. Past three hours, go to "When the run cannot finish".
- Check by evidence, not by report: read the diff and the CI result yourself before you merge.

## Outcomes, best first

1. **Fixed and live.** The PR merged and production reports its commit.
2. **Closed as not reproducible.** The builder could not make the bug happen on main and the evidence is on the issue.
3. **PR left open.** The fix exists but something stopped the merge. Alex is told what.
4. **Idle.** Nothing was eligible, or the run stood down. One line, no notification.

## 1. Before picking

1. `git fetch origin`, then read CLAUDE.md, VISION.md, and this skill as they are on `origin/main` (`git show origin/main:<path>`). The checkout you start in may be on another branch or behind. Never switch branches or change files in the main checkout: other sessions may be working in it.
2. `gh pr list --search "head:fix-one/"`. If an earlier run left a PR open, read its thread.
   - If its newest comment is the routine's own note saying it waits on Alex, and he has not answered since, leave it and go on to pick a new issue.
   - Otherwise finishing it is today's one thing. Yesterday's builder is gone, so start one new builder, briefed as in step 3 plus the PR's thread and its branch, then carry on from step 5. Do not pick a new issue.
3. Check CI on main: `gh run list --branch main --workflow ci --event push --limit 1 --json conclusion,headSha,databaseId`. If it failed, fixing main is today's one thing: brief the builder on that failure in place of an issue. If that builder cannot fix it, report outcome 3 and stop: do not merge anything onto a red main.
4. See who else is working. `gh pr list` and the files each open PR touches, `git worktree list`, and branches pushed in the last two days (`git for-each-ref --sort=-committerdate refs/remotes/origin --format='%(committerdate:short) %(refname:short)'`). Issues in code that another session's PR or fresh branch touches are off the table today.

## 2. Pick one

List the open issues (`gh issue list --state open --limit 100 --json number,title,labels,createdAt`). Order them: `sev:high`, `sev:medium`, `tech-debt`, `sev:low`, then `chore`, oldest first inside each group. A checklist of old review leftovers whose worst unticked item is low comes after all of these. (Why: structural debt is what keeps producing bugs, and on 2026-12-03 two runs in a row worked down one old checklist while a `tech-debt` guard waited behind it.)

Leave out, without reading:

- issues labeled `enhancement` or `needs-alex`
- issues with no `bug`, `chore`, or `tech-debt` label (these are product questions)
- issues labeled `fix-one-skip` whose newest comment is the routine's own skip note and is under 14 days old (a later comment from anyone means read it again)

Read the rest from the top, each in full with its comments, and the code it names. Take the first one that passes every test:

1. **It is the crew's call.** The fix does not turn on a product choice, wording, or layout that Alex would notice on his phone and have a taste about. A quoted ruling or an open question of his in the thread means skip.
2. **It is in bounds.** The fix needs nothing from the "Never" list below.
3. **Nobody else is in that code.** No open PR touches the files the fix will change.
4. **It fits one run.** One builder can reproduce it, fix it, test it, and walk it in about an hour.
5. **It is not the same bug again.** Look at the routine's merges of the last seven days (`gh pr list --state merged --search "head:fix-one/" --limit 10`). If this issue is in the same code as one of them and is the same kind of failure, another patch is the wrong fix: the shared cause is still there, and each patch adds rules around it. Skip it, and make sure one `tech-debt` issue names the shared cause, the fixes made so far, and the issues that come from it (file it if none does; it counts toward the run's two). That issue is a later run's pick when it fits one run, and otherwise waits for a session that can take it whole. (Why: on 2026-12-03 two runs patched the same rule twice, about 200 lines, and each review found the next bug of the family.)
6. **It is worth fixing.** This test is only for a low-severity bug, a chore, or a checklist leftover. Weigh what the problem costs someone using the app against what the fix adds: new code, new rules, and risk in code that works. When the fix costs more than the problem, the right move is to not fix it. Then:
   - on a checklist, tick the item and add "(won't do <date>: <reason>)" to its line
   - on an issue of its own, comment the reason and close it as not planned
   - never do this to a `sev:high` or `sev:medium` bug, to `tech-debt`, or to anything a person would see go wrong in the app. Those are skipped the usual way when they fail a test.

   A won't-do is housekeeping on the way, not the day's fix: keep picking. (Why: a run on 2026-12-03 added 135 lines to the deck's paging to save one repeated page read.)

An old "Follow-ups from #N" issue is a checklist. Its unit of work is one unticked item, or a few that live in the same code. Apply the tests to the item, not the whole issue. Rank a checklist by its worst unticked item, judged by CLAUDE.md's severity definitions, not by the label the issue carries: a checklist of small leftovers waits behind a real `sev:medium` bug.

When an issue fails a test, add the `fix-one-skip` label and one comment, written the way CLAUDE.md asks of every agent comment, that says in a sentence which test failed and why. If it already carries the label, add the comment only when your reason is new. This is what keeps tomorrow's run from re-reading it. Do not open a `needs-alex` issue for a skipped issue.

When an unticked item turns out to be fixed already, tick it and name the PR that fixed it, after checking that PR's diff really covers it. That is housekeeping on the way, not the day's fix: keep picking.

When one item of a checklist fails a test, do not label the issue. Edit the issue body and add to the end of that item's line "(fix-one skipped <date>: <reason>)", leaving it unticked. Later runs pass over an item marked that way for 14 days. Label the whole issue only when every unticked item is marked.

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

Start one builder (Agent tool). The brief carries:

- **The issue**, by number, and for a checklist issue the exact items. Tell it to read the issue and its comments in full.
- **What fixed means:** two or three checks you wrote before the build, each one something that can be seen: a test that fails on main and passes on the branch, a step in the app and what shows after it.
- **Where to work:** a new worktree at `.claude/worktrees/fix-one-<issue number>` on a branch named `fix-one/<issue number>-<short-name>`, cut from `origin/main`. Copy `.env.local` and `.env.development.local` from the main checkout into it (CLAUDE.md note, 2026-11-07). Run the dev server on a port nothing else is using (check with `lsof -i :<port>`) and note the server's PID. Walk as the test user `fix-one-<issue number>`.
- **Reproduce first.** Before changing anything, make the bug happen on main, in the running app at 390 by 844 or with a failing test, and keep the output. If it cannot be made to happen after a real attempt, stop and report what was tried. Do not fix a bug that was not seen.
- **Scope.** Fix what causes this issue and nothing beside it. Anything else broken goes into a "noticed, not touched" list in the report, never into the diff.
- **The "Never" list above**, word for word, with the instruction to stop and report if the fix turns out to need any of it.
- **How to finish:** tests for the change, the whole test suite, typecheck and lint, its own walk of the flow, then push and open the PR the way CLAUDE.md asks (the symptom, the root cause, how it was verified, each judgment call, a screenshot for a UI change). The PR says `Fixes #N` when the symptom the issue describes is fixed. Notes in the issue like "also in this code, not walked" do not keep it open. On a checklist issue it says `Fixes #N` only when no unticked item is left. It does not merge.
- **Safari's engine.** Potato runs on an iPhone, so a fix that leans on how the browser itself behaves (history and Back, events, storage, scrolling, focus, the keyboard, anything offline) is walked in WebKit as well as Chromium: Playwright's `webkit` with its iPhone device settings. Use `playwright@1.61.1`, the version whose Chromium and WebKit are installed on this machine. The report says which engines each walk ran in.
- **The machine rules:** never `pkill` or `killall`, stop only its own server by PID, file moves as standalone commands.
- **Its report:** what changed, which browser engines the walks ran in, each check and what it showed, the PR number, judgment calls, and the noticed-not-touched list.

## 4. If the bug would not reproduce

Read the builder's evidence. If it holds, comment it on the issue and close the issue as not planned, or tick the item on a checklist issue. If the attempt was thin, add `fix-one-skip` with the reason and leave it open. Either way the run ends here: go to step 7.

## 5. Review

Pick the tier from CLAUDE.md by what the diff touches: the full review for code that writes or deletes users' rows, the lighter one for a small fix, the targeted one otherwise. Start a fresh reviewer, only after the builder has handed back. Give it the PR number, the issue, and your checks from step 3. Never give it the builder's report or reasoning. Tell it to go looking for where the fix fails, and to post its findings on the PR.

The reviewer's brief also carries its setup, because it walks the app too: it works in the builder's worktree without changing files, runs its own dev server on a free port (the builder's server is stopped by then: confirm it), walks as the test user `fix-one-<issue number>-review`, stops its server by PID when done, and never runs `pkill` or `killall`.

Findings go back to the same builder (SendMessage to its agent id), then a fresh reviewer re-checks only the fixes. After three rounds without a clean review: small nits get fixed and merged, a real disagreement ends the run at outcome 3.

## 6. Merge and prove it

1. Read the diff yourself (`gh pr diff`). Confirm nothing in it is on the "Never" list or off the issue's path.
2. Wait for CI to pass. Just after a push `gh pr checks <n>` can say no checks are reported: wait until they appear, then run `gh pr checks <n> --watch --fail-fast` with a 20-minute timeout on the command. A red check goes back to the builder once. If it is red again, or CI never finishes, outcome 3.
3. Squash merge and delete the branch. Note the merge commit's SHA.
4. Prove it is live. Ask production which commit it runs: `curl -s https://potato-lac.vercel.app/api/version`. Check every minute, for up to ten minutes, until `sha` equals the merge commit. Never report a fix as live on anything less.
5. If production never reports the commit, look at the deployment (`vercel ls`, run from the main checkout, which is the one linked to Vercel).
   - The deployment failed: open a PR that only reverts the merge (`gh pr revert <n>`), merge it once CI passes, and check production the same way, for up to ten minutes. A pure revert of the run's own merge needs no review: it restores code that was already reviewed. Reopen the issue with what happened.
   - There is no failed deployment (Vercel is slow or down), or the revert does not show up either: change nothing more.
   - Either way this is outcome 3, and the notification says exactly which state production is in.

## 7. Close out

1. On a checklist issue, tick the items that were fixed, each with the PR number. Close the issue when no unticked item is left.
2. From the builder's noticed-not-touched list and the reviewer's findings outside the PR's change, file at most two issues, the most severe, after checking they are not already open. One issue is one symptom with its steps. Never add a new bug to an existing issue's thread to keep that issue open, and file only what an agent saw happen: a risk read from the code and not reproduced is one line in your final message, not an issue. Label each the way CLAUDE.md says (`bug` with one severity, or `tech-debt`, or `chore`). The cap keeps the routine from filling the heap faster than it empties it.
3. Clean up: confirm no dev server of this run is still listening (stop any by its PID), run `bun run dev:user delete` for `fix-one-<issue number>` and `fix-one-<issue number>-review`, remove the worktree, and delete the local branch. Leave the worktree and the remote branch in place only when a PR is still open.
4. Tell Alex, with one push notification (the PushNotification tool: load it with ToolSearch if it is not loaded), in plain words for a phone:
   - outcome 1: what was broken and that the fix is live, with the PR number. If the fix leans on browser behaviour and was not walked in WebKit, say so and give the few taps that would check it on his phone.
   - outcome 2: which issue was closed and why
   - outcome 3: what stopped the merge and what he is being asked, in one sentence
   - outcome 4: no notification
5. End with a short final message: the outcome, the issue, the PR, and which model this session ran on.

## When the run cannot finish

A builder that fails, a command the permission classifier denies twice, or anything else that stops the run: do not start a second builder and do not repair the fix by hand. If a PR exists, comment where things stand and leave it open for tomorrow's run to pick up. When what it waits on is Alex, say so in that comment in the words "waiting on Alex", so tomorrow's run leaves it alone. If none exists, clean up as in step 7. Then report outcome 3.

## Hard rules

- One issue per run. A second problem found on the way is a line in a list, never part of the diff.
- Everything the run writes on GitHub follows CLAUDE.md's environment notes: how agent-written text must open, and that the repo is public.
- The routine never opens a `needs-alex` issue for something small. If a run meets a question that is truly Alex's (product direction, an invariant, something hard to undo), it says so in the notification and on the issue it concerns.
