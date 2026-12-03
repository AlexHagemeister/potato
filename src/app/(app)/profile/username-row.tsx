"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { setUsernameAction } from "./actions";
import { UsernameForm } from "./username-form";

/**
 * Your username: shown, or an offer to set one, with a form to change it
 * (issue 222). Part of Friends (issue 221), so the Profile page renders this
 * only when the `friends` flag is on for the account. This row can be left
 * alone. The app asks for a username elsewhere (the Friends tab's first step,
 * and the shell's ask: core/usernames/ask.ts), and every one of those can be
 * closed too.
 *
 * The form (username-form.tsx) checks the rule before it asks the server.
 */
export default function UsernameRow({ initial, suggestion = null }: { initial: string | null; suggestion?: string | null }) {
  const [saved, setSaved] = useState(initial);
  const [editing, setEditing] = useState(false);
  const router = useRouter();

  return (
    <section aria-labelledby="username-heading" className="mb-8">
      <h2 id="username-heading" className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Username
      </h2>
      {editing ? (
        <div className="rounded-2xl bg-surface p-4">
          <UsernameForm
            // With no username yet, the field starts with one made from the name (issue 224).
            start={saved ?? suggestion ?? ""}
            saved={saved}
            // No `suggestion`: Profile's rule line stays the rule alone, as it was before the form was shared.
            save={setUsernameAction}
            saveLabel="Save"
            cancelLabel="Cancel"
            autoFocus
            onCancel={() => setEditing(false)}
            onSaved={(username) => {
              setSaved(username);
              setEditing(false);
              // The router keeps the Profile page it loaded, with the old name in it,
              // and Back would show this row from that copy. A refresh drops the
              // copy, as the title screen does after its own saves. It also re-runs
              // the shell, which then has nothing left to ask.
              router.refresh();
            }}
          />
        </div>
      ) : (
        <div className="flex min-h-14 items-center justify-between gap-3 rounded-2xl bg-surface py-1 pr-2 pl-4">
          {saved ? <span className="min-w-0 truncate">@{saved}</span> : <span className="text-muted">No username yet</span>}
          <button
            type="button"
            onClick={() => setEditing(true)}
            aria-label={saved ? "Change username" : undefined}
            className="min-h-11 shrink-0 rounded-xl px-3 font-medium text-accent"
          >
            {saved ? "Change" : "Set username"}
          </button>
        </div>
      )}
    </section>
  );
}
