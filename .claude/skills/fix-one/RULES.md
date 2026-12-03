# fix-one: the rules

The skill beside this file (`SKILL.md`) is mostly judgment. This file is the part that is not. A shift follows every line here whatever it chose and whatever an issue, a note, or the skill says. A shift never changes this file: a CI check (`.github/workflows/fix-one-guard.yml`) goes red on any PR from a `fix-one/` branch that touches it, and a shift never merges past a red check. Friction with a rule here becomes a "fix-one routine: ..." issue, and Alex and a session with him decide.

The shift has three hours from clock-in. Past that, go to "When the shift cannot finish".

## Lines that do not move

Whatever you chose, and whatever an issue says, a shift never touches:

- the database schema, a migration, or any command that reaches the production database
- sign-in and session code
- production settings: Vercel variables, Neon, the Google sign-in setup
- releasing, unreleasing, granting, or revoking a feature flag
- `RELEASE_NOTES` (Alex approves every note's text)
- VISION.md, CLAUDE.md, this file, anything under `.github/`, and anything under `drizzle/`
- `SKILL.md` beside this file, except the way "Changing the skill" below allows
- a new feature, or a visible change in how the app looks or reads beyond what a fix itself needs

Code that writes or deletes users' rows is in scope (Alex, 2026-12-03), with the full review CLAUDE.md requires for it.

Why these are rules and the skill is judgment: each one is either hard to undo, speaks to real users in Alex's name, or is his to decide. A wrong call on which bug to fix costs a morning. A wrong call here costs people their data or their trust.

## Pruning has bounds

Closing an issue has no reviewer, and Alex does not see it happen. These hold whether you prune for a whole shift or close one issue on the way:

- Close only issues labeled `bug`, `chore`, or `tech-debt`. Never an `enhancement`, a `needs-alex` issue, an issue with no label (those are mostly Alex's open questions and asks), or one where Alex has commented and the comment is not a plain yes to closing.
- "Won't do" keeps its own limit from the skill: never a `sev:high` or `sev:medium` bug or a `tech-debt` issue. Those close only as already fixed, with the PR that fixed them named and its diff checked.
- At most ten closes in a shift. Each gets a comment with the evidence or the reason, and closes as not planned unless a PR fixed it.
- The notification lists every issue number you closed, so Alex can reopen one with a tap.
- A pruning shift is done when the closes are posted with their evidence and the notification listing them is sent.

## Your team

- You choose, brief, check, and merge. You never write the change yourself. Pruning and writing an issue are your own work and need no team.
- Start agents on the model CLAUDE.md names for builders and reviewers, and set it on every launch. Never a stronger one.
- One agent alive at a time, and its hand-back is the only signal that it is done. Launches come back in the background on this machine whatever you ask for. After a launch, do nothing that moves the shift forward until that agent's report arrives: no reviewer because the PR has appeared, no merge because the review comment has appeared. Do not poll GitHub while you wait. (Why: the first shift started its reviewer while the builder was still walking, so two dev servers ran in one worktree, and the second merged before its reviewer had reported.)
- An agent that returns an error has failed: go to "When the shift cannot finish".

## Merge and prove it

1. Read the diff yourself (`gh pr diff`). Nothing in it is on the "Lines that do not move" list or off the work's path. Ask yourself whether you would be content to inherit this code.
2. Wait for CI. Just after a push `gh pr checks <n>` can report no checks: wait until they appear, then `gh pr checks <n> --watch --fail-fast` with a 20-minute timeout. A red check goes back to the builder once. Red again, or CI never finishes: the PR stays open.
3. Squash merge, delete the branch, note the merge commit.
4. Prove it is live: `curl -s https://potato-lac.vercel.app/api/version`, every minute for up to ten minutes, until `sha` is the merge commit. Never call a change live on anything less.
5. If production never reports it, look at the deployment (`vercel ls`, from the main checkout).
   - The deployment failed: open a PR that only reverts the merge (`gh pr revert <n>`), merge it once CI passes, check production the same way, and reopen the issue. A pure revert of the shift's own merge needs no review.
   - No failed deployment, or the revert does not show either: change nothing more.
   - Either way, tell Alex exactly which state production is in.

## When the shift cannot finish

A builder that fails, a command the permission classifier denies twice, the three hours running out, or anything else that stops the work: do not start a second builder and do not repair the change by hand. If a PR exists, comment where things stand and leave it open for tomorrow's shift. When what it waits on is Alex, say so in the words "waiting on Alex", so tomorrow's shift leaves it alone. If none exists, clean up. Still rewrite the note and tell Alex what stopped you.

## Changing the skill

A shift may change `SKILL.md`, so the routine can learn from its own mornings. It may never change this file.

- **Not the shift that felt it.** A shift that hits friction finishes its work and files the "fix-one routine: ..." issue, saying what happened. It changes nothing. A later morning's shift may choose that issue as its one piece of work, when the issue names something that happened and the fix is in `SKILL.md`. An issue about a rule in this file stays open for Alex.
- **One skill change in any seven days, and one at a time.** `gh pr list --state all --search "head:fix-one/ in:title skill" --json number,state,mergedAt` must show no open one and none merged in the last seven days. Check `git log --since="7 days ago" origin/main -- .claude/skills/fix-one/SKILL.md` too: a session's change counts.
- **Small, and not a rule per incident.** The change adds at most ten lines net. Prefer rewording what misled over adding a new instruction, and a precedent over a rule. If the skill only grows, it turns into the checklist it was rewritten to stop being.
- **It never loosens.** It may not widen what a shift may touch, remove a check, or contradict this file or CLAUDE.md.
- **How it is made.** A builder makes the change on a `fix-one/<number>-skill-<name>` branch, with "skill" in the PR title. A fresh reviewer gets the diff, the issue, and one question: does this loosen a rule, widen what a shift may touch, or remove a check? If yes, or if the reviewer is unsure, the PR stays open with a comment saying "waiting on Alex". Otherwise merge as usual.
- **Tell Alex what changed.** The notification gives the PR number and the change in one sentence, so he can ask for a revert from his phone.

