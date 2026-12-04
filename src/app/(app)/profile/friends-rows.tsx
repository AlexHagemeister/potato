"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import type { FriendSettings } from "@/core/friends/friends";
import { DISPLAY_NAME_MAX_LENGTH } from "@/core/friends/rule";
import { setDisplayNameAction, setFindableByNameAction } from "./actions";
import { displayNameDraftProblem } from "./display-name-copy";
import { PhotoRow } from "./photo-row";
import UsernameRow from "./username-row";

/**
 * How friends find you (issues 222, 223, and 224): your photo, your username,
 * the name they see, and whether they can find you by that name. Part of Friends (issue
 * 221), so the Profile page renders this only when the `friends` flag is on
 * for the account. Loaded through early-row.tsx.
 */
export default function FriendsRows({ initial }: { initial: FriendSettings & { suggestion: string | null } }) {
  const [settings, setSettings] = useState<FriendSettings>(initial);
  return (
    <>
      <PhotoRow username={initial.username} name={settings.displayName} initial={initial.photo} />
      {/* Keyed by the username, so one set elsewhere (the shell's ask, then a refresh from the server) starts the row afresh. */}
      <UsernameRow key={initial.username ?? ""} initial={initial.username} suggestion={initial.suggestion} />
      <NameRow settings={settings} onSaved={setSettings} />
      <FindableSwitch settings={settings} onSaved={setSettings} />
    </>
  );
}

function NameRow({ settings, onSaved }: { settings: FriendSettings; onSaved: (s: FriendSettings) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const router = useRouter();
  const fieldId = useId();
  const noteId = useId();
  const errorId = useId();

  async function save(name: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    let result: Awaited<ReturnType<typeof setDisplayNameAction>>;
    try {
      result = await setDisplayNameAction(name);
    } catch {
      result = { ok: false, error: "Couldn't save. Try again." };
    }
    inFlight.current = false;
    setSaving(false);
    if (result.ok) {
      onSaved(result.value);
      setEditing(false);
      // The name heads the Profile tab too, from the copy the router holds.
      router.refresh();
    } else {
      setError(result.error);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (draft.replace(/\s+/g, " ").trim() === settings.displayName) {
      setEditing(false);
      return;
    }
    const problem = displayNameDraftProblem(draft);
    if (problem !== null) {
      setError(problem);
      return;
    }
    void save(draft);
  }

  return (
    <section aria-labelledby="display-name-heading" className="mb-8">
      <h2 id="display-name-heading" className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Name
      </h2>
      {editing ? (
        <form onSubmit={onSubmit} noValidate className="rounded-2xl bg-surface p-4">
          <label htmlFor={fieldId} className="sr-only">
            Name
          </label>
          <input
            id={fieldId}
            type="text"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            autoComplete="name"
            enterKeyHint="done"
            autoFocus
            readOnly={saving}
            maxLength={DISPLAY_NAME_MAX_LENGTH * 2}
            aria-describedby={error ? `${noteId} ${errorId}` : noteId}
            aria-invalid={error !== null}
            className="h-11 w-full rounded-xl bg-surface-raised px-3 outline-none"
          />
          <p id={noteId} className="mt-2 px-1 text-sm text-muted">
            Friends see this name and can find you by it.
          </p>
          {error && (
            <p id={errorId} role="alert" className="mt-2 px-1 text-sm text-red-400">
              {error}
            </p>
          )}
          {settings.customName && (
            <button
              type="button"
              onClick={() => void save(null)}
              disabled={saving}
              className="mt-2 min-h-11 px-1 text-sm font-medium text-accent disabled:text-muted"
            >
              Use my Google name ({settings.googleName})
            </button>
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
          <span className="min-w-0">
            <span className="block truncate">{settings.displayName}</span>
            {!settings.customName && <span className="block text-sm text-muted">From your Google account</span>}
          </span>
          <button
            type="button"
            onClick={() => {
              setDraft(settings.displayName);
              setError(null);
              setEditing(true);
            }}
            aria-label="Change name"
            className="min-h-11 shrink-0 rounded-xl px-3 font-medium text-accent"
          >
            Change
          </button>
        </div>
      )}
    </section>
  );
}

function FindableSwitch({ settings, onSaved }: { settings: FriendSettings; onSaved: (s: FriendSettings) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shown as the tap asks while the save is out, and put back if it fails.
  const [shown, setShown] = useState<boolean | null>(null);
  const on = shown ?? settings.findableByName;
  const router = useRouter();

  async function toggle() {
    if (saving) return;
    const next = !on;
    setShown(next);
    setSaving(true);
    setError(null);
    try {
      const result = await setFindableByNameAction(next);
      if (result.ok) {
        onSaved(result.value);
        // The router keeps this tab's copy for 30 seconds (issue 294): refreshed, it shows the switch as saved.
        router.refresh();
      } else setError(result.error);
    } catch {
      setError("Couldn't save. Try again.");
    }
    setShown(null);
    setSaving(false);
  }

  return (
    <section className="-mt-5 mb-8">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="findable-label"
        aria-describedby="findable-note"
        onClick={toggle}
        className="flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-2 text-left"
      >
        <span>
          <span id="findable-label" className="block font-medium">Let people find me by name</span>
          <span id="findable-note" className="block text-sm text-muted">
            {on ? "Anyone on Potato can find you by your name." : "Only someone who types your exact username can find you."}
          </span>
        </span>
        <span aria-hidden="true" className={`relative h-8 w-13 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-surface-raised"}`}>
          <span className={`absolute top-1 h-6 w-6 rounded-full bg-white transition-[left] ${on ? "left-6" : "left-1"}`} />
        </span>
      </button>
      {error && (
        <p role="alert" className="mt-2 px-1 text-sm text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
