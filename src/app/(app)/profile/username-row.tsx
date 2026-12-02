"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { setUsernameAction } from "./actions";
import { USERNAME_RULE, usernameDraftProblem } from "./username-copy";

/**
 * Your username: shown, or an offer to set one, with a form to change it
 * (issue 222). Part of Friends (issue 221), so the Profile page renders this
 * only when the `friends` flag is on for the account. This row forces
 * nothing: it can be left alone.
 *
 * The form checks the rule before it asks the server, so a name that breaks
 * it is refused under the field at once. The server checks again and decides
 * whether the name is taken.
 */
export default function UsernameRow({ initial, suggestion = null }: { initial: string | null; suggestion?: string | null }) {
  const [saved, setSaved] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards the request itself: a second submit before React re-renders must not send twice.
  const inFlight = useRef(false);
  const router = useRouter();
  const fieldId = useId();
  const ruleId = useId();
  const errorId = useId();

  function open() {
    // With no username yet, the field starts with one made from the name (issue 224).
    setDraft(saved ?? suggestion ?? "");
    setError(null);
    setEditing(true);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (draft === saved) {
      setEditing(false);
      return;
    }
    const problem = usernameDraftProblem(draft);
    if (problem !== null) {
      setError(problem);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    let result: Awaited<ReturnType<typeof setUsernameAction>>;
    try {
      result = await setUsernameAction(draft);
    } catch {
      // The request never got an answer (no connection, a deploy mid-flight).
      result = { ok: false, error: "Couldn't save. Try again." };
    }
    inFlight.current = false;
    setSaving(false);
    if (result.ok) {
      setSaved(result.value);
      setEditing(false);
      // The router keeps the Profile page it loaded, with the old name in it,
      // and Back would show this row from that copy. A refresh drops the
      // copy, as the title screen does after its own saves.
      router.refresh();
    } else {
      setError(result.error);
    }
  }

  return (
    <section aria-labelledby="username-heading" className="mb-8">
      <h2 id="username-heading" className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Username
      </h2>
      {editing ? (
        <form onSubmit={onSubmit} noValidate className="rounded-2xl bg-surface p-4">
          <label htmlFor={fieldId} className="sr-only">
            Username
          </label>
          <div className="flex h-11 items-center rounded-xl bg-surface-raised px-3">
            <span aria-hidden className="text-muted">
              @
            </span>
            <input
              id={fieldId}
              type="text"
              name="username"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
              // An iPhone would otherwise capitalize the first letter or swap in a word, and both are refused.
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="done"
              autoFocus
              // Locked while a save is out, so the server's answer always lands under the name it was asked about.
              readOnly={saving}
              aria-describedby={error ? `${ruleId} ${errorId}` : ruleId}
              aria-invalid={error !== null}
              className="h-full min-w-0 flex-1 bg-transparent pl-0.5 outline-none"
            />
          </div>
          <p id={ruleId} className="mt-2 px-1 text-sm text-muted">
            {USERNAME_RULE}
          </p>
          {error && (
            <p id={errorId} role="alert" className="mt-2 px-1 text-sm text-red-400">
              {error}
            </p>
          )}
          <div className="mt-3 flex gap-3">
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={saving}
              className="min-h-11 flex-1 rounded-xl bg-surface-raised px-4 font-medium disabled:text-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 flex-1 rounded-xl bg-accent px-4 font-semibold text-black disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex min-h-14 items-center justify-between gap-3 rounded-2xl bg-surface py-1 pr-2 pl-4">
          {saved ? <span className="min-w-0 truncate">@{saved}</span> : <span className="text-muted">No username yet</span>}
          <button
            type="button"
            onClick={open}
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
