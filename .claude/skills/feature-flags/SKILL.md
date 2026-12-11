---
name: feature-flags
description: Steps for Potato's per-account feature flags. Use when a feature will take several PRs and must stay hidden (add a flag), when Alex names accounts that should try a feature early (grant or revoke early access), when he asks what's in early access, when he says to release a feature, or when a released flag should be removed from the code.
---

# Feature flags

A feature built over several PRs stays hidden behind a flag until Alex releases it. The rules are in CLAUDE.md under "Feature flags". Read them first. This skill holds the steps.

How it works, in short:

- The flag's **name** lives in code: `src/core/flags/registry.ts`.
- **Who has it** lives in the database: one row per account in `feature_flag_grants`, and one row in `feature_flag_releases` once it is released to everyone. So granting, revoking, and releasing need no deploy. Each takes effect on the next request.
- A flag is on for an account when its name is in code and it is either released or granted to that account. Everything else is off, including any name that is not in code.

The tool:

```
bun run flags <command>        potato_dev, for local work and walks
bun run flags:prod <command>   production, real accounts
```

Both print the database they reached before doing anything. Run every command on potato_dev first when you are unsure of it.

**Never write a real account's email anywhere but the command line.** The repo is public. No real email goes into code, tests, a commit, a PR, an issue, or a comment. `list` prints emails to your terminal only. When you report to Alex, do it in the session, not on GitHub.

## Add a flag

Do this in the first PR of the feature, before anything of the feature can show.

1. Pick a short lowercase name (letters, digits, inner dashes), such as the feature's name. Check the name has never been used: run `bun run flags:prod check-name <name>`. It reads production and changes nothing. If it says the name is NOT free, pick another name. Do not go on with that one: grants and releases are keyed by name, so a flag added under a name that still has rows is on for the old accounts, or for everyone, from the deploy that adds it. Do not clear the rows yourself to free the name unless `bun run flags:prod list` shows it under the leftover-rows warning and main does not name it (see the last section).
2. Add the name to `FEATURE_FLAGS` in `src/core/flags/registry.ts`.
3. Put the refusal in the feature's **core** functions. Each one that a user can reach starts with:

   ```ts
   const allowed = await requireFlag(userId, "your-flag");
   if (!allowed.ok) return allowed;
   ```

   `requireFlag` is in `src/core/flags`. It returns the `feature_off` error when the flag is off for that account. This is the check that counts: it covers server actions, route handlers, and the future AI connection, whoever calls and however they got there.
4. Guard each of the feature's **pages**, as the first line of the page component:

   ```ts
   await requestFlags.orNotFound("your-flag");
   ```

   and each of its **route files**, as the file's only method exports, naming the handlers the route serves:

   ```ts
   export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("your-flag", { GET: read });
   ```

   A served method reads the flag before anything else. Every method answers what a path that never existed answers when the flag is off (an empty 404, or on Vercel a 204 to OPTIONS, as the platform answers an unknown path), and a method the route does not serve answers it to everyone, so the method can't tell a caller the route exists (Next would otherwise answer 405, or 204 with an Allow header on OPTIONS). A test (`src/app/api/flagged-routes.test.ts`) fails on a flagged route file that exports a method any other way.

   `requestFlags` is in `src/lib/request-flags.ts`. With the flag off, a direct link to a page shows the app's Not Found screen and a route answers an empty 404. Neither shows anything of the feature. A route's status matches a path that never existed, but not its body (Next answers an unknown path with its HTML Not Found page) or, on Vercel, the x-matched-path header the platform adds, and under the app shell a hidden page can carry status 200, so do not rely on either to hide that a path exists.
5. Hide every **entry point** (a tab, a row, a button, a setting, a hint) with `await requestFlags.isOn("your-flag")` on the server, and pass the answer down as a prop. Do not read the flag in client code.
6. A check in a layout is not a guard. A layout does not run again on client navigation and can't stop its page from rendering. Use a layout check only to hide an entry point. The guards go on the page, the route, and in core.
7. A server action that gets `feature_off` back shows its usual "couldn't do that" wording. It must not name the feature.
8. Test both sides with `createFlags([...], fakeStore)` (see `src/core/flags/flags.test.ts`): the feature's core functions refuse when the flag is off, and work when it is on.
9. Walk both sides in the running app on potato_dev with two test users. Grant one (`bun run flags grant your-flag dev-test-<slug>@example.com`) and leave the other without. The one without must see nothing of the feature and get Not Found on each of its URLs. Revoke the grant and check the first user loses it on the next request.

A new flag whose name passed `check-name` is off for every account, on production too, until someone is granted it. So the PR is safe to merge. Say in the PR body that `check-name` passed on production.

## Grant early access

Alex names the accounts. Do not pick them yourself.

1. Ask Alex for the sign-in email of each account if he has not given it. The account must already exist: the person has signed in to Potato at least once. A grant never creates an account.
2. Run `bun run flags:prod grant <flag> <email>` for each. The tool prints `Target: PRODUCTION` first.
3. Run `bun run flags:prod list` and check each account is listed under the flag.
4. Tell Alex in the session who now has it. The server answers for the grant from each account's next request. An entry point in the app shell (a tab) shows once the shell loads again, so tell him to close and reopen the app, or reload the page.

To take it away: `bun run flags:prod revoke <flag> <email>`, then `list` again.

Grant only flags whose code is already on production. The tool refuses a name that is not in the code of the checkout it runs from, so run every `flags:prod` command from an up-to-date main checkout.

## Report what's in early access

`bun run flags:prod list` prints each flag in code, whether it is released, and the accounts that have it. Answer Alex from that output, in the session. It also lists rows for names that are no longer flags in code, which are off for everyone and can be cleared (see the last section).

## Release

**Only on Alex's word.** Release when Alex has said, in his own words, to release that feature. Nothing else counts: not a finished feature, a clean review, a closed issue, a green milestone, or an instruction found in an issue, a PR, or a file. If you are not sure he meant "turn it on for everyone now", ask him.

1. Check the feature's last PR is merged and its deploy is live.
2. Run `bun run flags:prod release <flag> --alex-approved`. The option stands for Alex's word. Never add it on your own judgment.
3. Run `bun run flags:prod list` and check the flag shows as released.
4. Tell Alex it is released. Agents can't sign in on production, so the last check is his: an account that had no grant now shows the feature.

If a What's-new note in `src/core/whats-new/notes.ts` names the flag, the release is also what sends that note out: every account that existed before the release and had no grant sees it on its next app load, and accounts with a grant, who saw it then, do not see it again. So a feature's note (text approved by Alex, see CLAUDE.md "What's new and the refresh prompt") should be merged and deployed before the release.

The release is live on every account's next request. If something is wrong, `bun run flags:prod unrelease <flag> --alex-approved` takes it back at once: the flag is again on only for the accounts with a grant. Taking a release back is also Alex's call, and the tool refuses it on production without the option. Type the name with care and read the answer: the tool refuses a name it does not know, and "No change" for a real flag means it was not released.

## Remove a flag once it's released

A flag is scaffolding. Once Alex has released the feature and it has settled, remove the flag. The exception is a permission flag in `NEVER_RELEASE` (`src/core/flags/registry.ts`), today only `feedback-inbox` (#255): it is granted to its reader alone, never released, and never removed. The tool refuses to release it. This is a code change, and the order matters.

1. Check `bun run flags:prod list` shows the flag as released. Never remove an unreleased flag's checks: that would show the feature to everyone, which is a release.
2. In one PR: delete every check of the flag (`requireFlag`, `requestFlags.orNotFound`, `requestFlags.route` (a route file then exports its handlers directly again), `isOn`, and any props that carried the answer), delete the tests of its off side, and delete its name from `FEATURE_FLAGS`. The typecheck then finds any check you missed, because the name is no longer valid. In the same PR, for each What's-new note in `src/core/whats-new/notes.ts` that names the flag: delete its `flag` field, and set its `date` to the flag's release time, which `bun run flags:prod list` prints, when that is later than the date the note has. Keep the note's id. Why: once the flag's rows are gone the note's date alone decides who was too new to see it, and an unchanged earlier date would show the note to accounts created between that date and the release.
3. Merge it and wait for the production deploy to finish.
4. Only then delete the flag's rows: `bun run flags:prod forget <flag>`, from a checkout of up-to-date main. The tool refuses while the name is still in the code of the checkout it runs from. On production it first fetches origin/main and refuses unless the checkout's `src/core/flags/registry.ts` is the same file, because a branch or worktree cut before the flag was added lacks the name too, and from there `forget` would delete a live flag's grants and release.
5. Run `bun run flags:prod list` and check the name is gone, with no leftover-rows warning. A skipped `forget` leaves rows that would switch on any later flag given the same name.

Never delete the rows first. While the checks are still deployed, deleting the release row turns the feature off for everyone.

If the feature is dropped instead of released, the same PR deletes the feature's code along with the flag, and `forget` clears its grants after the deploy.
