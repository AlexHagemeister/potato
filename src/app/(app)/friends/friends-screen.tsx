"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { FriendsOverview, PairAction, Person, Relation } from "@/core/friends/friends";
import { SEARCH_MAX_LENGTH, SEARCH_MIN_LENGTH } from "@/core/friends/rule";
import { Avatar } from "../_components/avatar";
import { Screen, ScreenTitle } from "../_shell/screen";
import { setUsernameAction } from "../profile/actions";
import { USERNAME_RULE, usernameDraftProblem } from "../profile/username-copy";
import { friendAction, reloadFriendsAction, searchPeopleAction } from "./actions";

/** What a friend can see, in one line (VISION § Friends, and Alex's ruling of 2026-12-02 that friends see reviews: issue 229). */
const WHAT_FRIENDS_SEE =
  "Friends see your Watchlist, your Seen list with your ratings, your Passed list, and your reviews. Never your skipped titles or your settings.";

/** How long typing must pause before a search goes out. */
const SEARCH_PAUSE_MS = 250;

/**
 * The Friends tab (issue 224). With no username yet, it asks for one first,
 * offering one made from your name. Then: a search by name or username, your
 * incoming requests, your friends, and the requests you sent.
 */
export function FriendsScreen({ initial, suggestion }: { initial: FriendsOverview; suggestion: string | null }) {
  // The page keys this screen by the username, so setting one (a refresh from the server) starts it afresh.
  const [overview, setOverview] = useState(initial);

  // Coming back to the app: someone may have answered while it was away.
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== "visible") return;
      reloadFriendsAction()
        .then((r) => r.ok && setOverview(r.value))
        .catch(() => {});
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  return (
    <Screen>
      <ScreenTitle>Friends</ScreenTitle>
      {overview.me.username === null ? (
        <PickUsername name={overview.me.displayName} suggestion={suggestion} />
      ) : (
        <FriendsHome overview={overview} onOverview={setOverview} />
      )}
    </Screen>
  );
}

/** The first step: a username, so friends can find you. */
function PickUsername({ name, suggestion }: { name: string; suggestion: string | null }) {
  const [draft, setDraft] = useState(suggestion ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const router = useRouter();
  const fieldId = useId();
  const ruleId = useId();
  const errorId = useId();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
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
      result = { ok: false, error: "Couldn't save. Try again." };
    }
    inFlight.current = false;
    setSaving(false);
    if (result.ok) router.refresh();
    else setError(result.error);
  }

  return (
    <section aria-labelledby={`${fieldId}-heading`} className="rounded-2xl bg-surface p-4">
      <h2 id={`${fieldId}-heading`} className="text-lg font-semibold">
        Pick a username
      </h2>
      <p className="mt-1 text-muted">
        Friends find you by your name, <span className="text-foreground">{name}</span>, or by your username. You can change
        both in Profile.
      </p>
      <form onSubmit={onSubmit} noValidate className="mt-4">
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
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            readOnly={saving}
            aria-describedby={error ? `${ruleId} ${errorId}` : ruleId}
            aria-invalid={error !== null}
            className="h-full min-w-0 flex-1 bg-transparent pl-0.5 outline-none"
          />
        </div>
        <p id={ruleId} className="mt-2 px-1 text-sm text-muted">
          {USERNAME_RULE}
          {suggestion && draft === suggestion ? " We made this one from your name." : ""}
        </p>
        {error && (
          <p id={errorId} role="alert" className="mt-2 px-1 text-sm text-red-400">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={saving}
          className="mt-3 min-h-11 w-full rounded-xl bg-accent px-4 font-semibold text-black disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save username"}
        </button>
      </form>
      <p className="mt-4 text-sm text-muted">{WHAT_FRIENDS_SEE}</p>
    </section>
  );
}

type SearchView =
  | { kind: "idle" }
  | { kind: "short" }
  | { kind: "loading" }
  | { kind: "results"; people: Person[] }
  | { kind: "error"; message: string };

function FriendsHome({ overview, onOverview }: { overview: FriendsOverview; onOverview: (o: FriendsOverview) => void }) {
  const [query, setQuery] = useState("");
  // The last answer the server gave, and the text it answered.
  const [answer, setAnswer] = useState<{ text: string; view: SearchView } | null>(null);
  // Each person's button is busy while its action is out, keyed by username.
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const text = query.replace(/\s+/g, " ").trim().replace(/^@/, "").trim();
  const long = [...text].length >= SEARCH_MIN_LENGTH;
  useEffect(() => {
    const mine = ++seq.current;
    if (!long) return;
    const timer = setTimeout(() => {
      searchPeopleAction(text)
        .then((r) => {
          if (mine !== seq.current) return;
          setAnswer({ text, view: r.ok ? { kind: "results", people: r.value } : { kind: "error", message: r.error } });
        })
        .catch(() => {
          if (mine === seq.current) setAnswer({ text, view: { kind: "error", message: "Search isn't working right now. Try again." } });
        });
    }, SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, long]);

  // While a new answer is on its way, the last results stay up instead of flashing away.
  const search: SearchView =
    text.length === 0
      ? { kind: "idle" }
      : !long
        ? { kind: "short" }
        : answer?.text === text
          ? answer.view
          : answer?.view.kind === "results"
            ? answer.view
            : { kind: "loading" };

  async function act(person: Person, action: PairAction) {
    if (busy.has(person.username)) return;
    setBusy((b) => new Set(b).add(person.username));
    setError(null);
    try {
      const r = await friendAction({ username: person.username, key: person.key }, action);
      if (r.ok) {
        onOverview(r.value.overview);
        setAnswer((a) =>
          a?.view.kind === "results"
            ? {
                ...a,
                view: {
                  ...a.view,
                  people: a.view.people.map((p) => (p.username === person.username ? { ...p, relation: r.value.relation } : p)),
                },
              }
            : a,
        );
      } else {
        setError(r.error);
        // The screen may be out of date (they renamed, or lost the feature):
        // read it again so it shows where things stand now.
        void reloadFriendsAction()
          .then((o) => {
            if (o.ok) onOverview(o.value);
          })
          .catch(() => {});
      }
    } catch {
      setError("Couldn't do that. Check your connection and try again.");
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(person.username);
        return next;
      });
    }
  }

  const { me, incoming, outgoing, friends } = overview;
  const searching = search.kind !== "idle";
  const nothingYet = incoming.length === 0 && outgoing.length === 0 && friends.length === 0;

  return (
    <>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          (document.activeElement as HTMLElement | null)?.blur();
        }}
        className="sticky top-0 z-10 -mx-4 bg-background px-4 pb-2"
      >
        <div className="flex items-center gap-2 rounded-xl bg-surface px-3">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-muted" aria-hidden>
            <circle cx="11" cy="11" r="6.5" />
            <path d="m20 20-4.2-4.2" />
          </svg>
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            aria-label="Find friends by name or username"
            placeholder="Name or username"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={SEARCH_MAX_LENGTH}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="-mr-1 h-11 px-2 text-muted">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>
      </form>
      <p className="mb-4 px-1 text-sm text-muted">
        You appear as <span className="text-foreground">{me.displayName}</span> (@{me.username}).{" "}
        <Link href="/profile" className="font-medium text-accent">
          Change
        </Link>
      </p>

      {error && (
        <p role="alert" className="mb-4 rounded-xl bg-surface px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {searching ? (
        <SearchResults view={search} busy={busy} onAct={act} />
      ) : (
        <>
          {incoming.length > 0 && (
            <Section title="Requests" count={incoming.length}>
              {incoming.map((p) => (
                <PersonRow key={p.username} person={p} note="Wants to be friends" stacked>
                  <SmallButton onClick={() => act(p, "decline")} disabled={busy.has(p.username)} label={`Decline ${p.name}`}>
                    Decline
                  </SmallButton>
                  <SmallButton primary onClick={() => act(p, "accept")} disabled={busy.has(p.username)} label={`Accept ${p.name}`}>
                    Accept
                  </SmallButton>
                </PersonRow>
              ))}
            </Section>
          )}
          {friends.length > 0 && (
            <Section title="Friends" count={friends.length}>
              {friends.map((p) => (
                <FriendRow key={p.username} person={p} busy={busy.has(p.username)} onRemove={() => act(p, "unfriend")} />
              ))}
            </Section>
          )}
          {outgoing.length > 0 && (
            <Section title="Sent requests" count={outgoing.length}>
              {outgoing.map((p) => (
                <PersonRow key={p.username} person={p} note="Waiting for them to accept">
                  <SmallButton onClick={() => act(p, "cancel")} disabled={busy.has(p.username)} label={`Cancel request to ${p.name}`}>
                    Cancel
                  </SmallButton>
                </PersonRow>
              ))}
            </Section>
          )}
          {nothingYet && (
            <div className="rounded-2xl bg-surface p-4">
              <p className="font-semibold">Find your friends</p>
              <p className="mt-1 text-muted">
                Search for them by name or username above. When they accept, you can see each other&apos;s lists.
              </p>
            </div>
          )}
          <p className="mt-6 px-1 text-sm text-muted">{WHAT_FRIENDS_SEE}</p>
        </>
      )}
    </>
  );
}

function SearchResults({
  view,
  busy,
  onAct,
}: {
  view: SearchView;
  busy: Set<string>;
  onAct: (p: Person, a: PairAction) => void;
}) {
  if (view.kind === "short") return <Hint>Keep typing: at least {SEARCH_MIN_LENGTH} letters.</Hint>;
  if (view.kind === "loading") return <Hint>Searching…</Hint>;
  if (view.kind === "error") return <Hint>{view.message}</Hint>;
  if (view.kind !== "results") return null;
  if (view.people.length === 0) {
    return (
      <Hint>
        No one found. Check the spelling, or ask them for their username. Someone who turned off being found by name shows
        up only for their exact username.
      </Hint>
    );
  }
  return (
    <ul aria-label="People" className="divide-y divide-hairline overflow-hidden rounded-2xl bg-surface">
      {view.people.map((p) => (
        <PersonRow key={p.username} person={p} as="li">
          <RelationButton person={p} busy={busy.has(p.username)} onAct={onAct} />
        </PersonRow>
      ))}
    </ul>
  );
}

/** The one button a search result offers, by where that person stands with you. */
function RelationButton({ person, busy, onAct }: { person: Person; busy: boolean; onAct: (p: Person, a: PairAction) => void }) {
  const byRelation: Record<Relation, ReactNode> = {
    none: (
      <SmallButton primary onClick={() => onAct(person, "send")} disabled={busy} label={`Add ${person.name}`}>
        Add
      </SmallButton>
    ),
    requested: (
      <SmallButton onClick={() => onAct(person, "cancel")} disabled={busy} label={`Requested: cancel request to ${person.name}`}>
        Requested
      </SmallButton>
    ),
    incoming: (
      <SmallButton primary onClick={() => onAct(person, "accept")} disabled={busy} label={`Accept ${person.name}`}>
        Accept
      </SmallButton>
    ),
    friends: <span className="px-3 text-sm font-medium text-muted">Friends</span>,
  };
  return byRelation[person.relation];
}

function FriendRow({ person, busy, onRemove }: { person: Person; busy: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <div className="px-4 py-3">
        <p className="text-sm">
          Remove <span className="font-semibold">{person.name}</span> as a friend? You&apos;ll stop seeing each other&apos;s
          lists and reviews. They won&apos;t be told.
        </p>
        <div className="mt-2 flex justify-end gap-2">
          <SmallButton onClick={() => setConfirming(false)} disabled={busy}>
            Keep
          </SmallButton>
          <SmallButton danger onClick={onRemove} disabled={busy}>
            Remove
          </SmallButton>
        </div>
      </div>
    );
  }
  return (
    <PersonRow person={person} href={`/friends/${person.username}`}>
      <SmallButton onClick={() => setConfirming(true)} label={`Remove ${person.name}`}>
        Remove
      </SmallButton>
    </PersonRow>
  );
}

function PersonRow({
  person,
  note,
  href,
  as = "div",
  stacked = false,
  children,
}: {
  person: Person;
  note?: string;
  /** Where tapping the person goes (a friend's lists). Without it, the person is not a link. */
  href?: string;
  as?: "div" | "li";
  /** Buttons on their own line under the name, so two buttons never squeeze it. */
  stacked?: boolean;
  children?: ReactNode;
}) {
  const Tag = as;
  const inner = (
    <>
      <Avatar name={person.name} username={person.username} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{person.name}</p>
        <p className="truncate text-sm text-muted">@{person.username}</p>
        {note && <p className="truncate text-xs text-muted">{note}</p>}
      </div>
    </>
  );
  const who = href ? (
    <Link href={href} aria-label={`${person.name}'s lists`} className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
      {inner}
      <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted">
        <path d="m1 1 6 6-6 6" />
      </svg>
    </Link>
  ) : (
    <div className="flex min-w-0 flex-1 items-center gap-3">{inner}</div>
  );
  if (stacked) {
    return (
      <Tag className="block px-4 py-3">
        {who}
        <div className="mt-3 grid grid-cols-2 gap-2 [&>button]:w-full">{children}</div>
      </Tag>
    );
  }
  return (
    <Tag className="flex min-h-16 items-center gap-3 px-4 py-2">
      {who}
      <div className="flex shrink-0 gap-2">{children}</div>
    </Tag>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="mb-6">
      <h2 id={id} className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        {title} <span className="font-normal">({count})</span>
      </h2>
      <div className="divide-y divide-hairline overflow-hidden rounded-2xl bg-surface">{children}</div>
    </section>
  );
}

function SmallButton({
  children,
  onClick,
  disabled,
  primary,
  danger,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  label?: string;
}) {
  const look = primary ? "bg-accent text-black font-semibold" : danger ? "bg-red-500 text-white font-semibold" : "bg-surface-raised font-medium";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`min-h-11 min-w-11 rounded-xl px-4 text-sm disabled:opacity-50 ${look}`}
    >
      {children}
    </button>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="px-1 py-6 text-center text-muted">{children}</p>;
}
