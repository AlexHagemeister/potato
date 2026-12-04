"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { LinkedPerson, PairAction, Person } from "@/core/friends/friends";
import { Avatar } from "../../_components/avatar";
import { Screen } from "../../_shell/screen";
import { pickFirstUsernameAction } from "../../profile/actions";
import { UsernameForm } from "../../profile/username-form";
import { friendAction } from "../actions";
import ShareButton from "../share-button";
import { setWaiting } from "../waiting";

/** What the page hands this view: who the link names, or the step to pick a username first. */
type Initial = LinkedPerson | { kind: "pick"; name: string; suggestion: string | null };

/**
 * The page a username's link opens, for anyone who is not that person's friend (issue 226): the person, with one
 * button for where the two of you stand. A link to yourself says so. A reader without a username picks one first.
 * Core decided all of it (findByLink); this view only shows it and sends the button's action.
 *
 * Loaded through extra-view.tsx, so only an account with the feature fetches it. A default export for that reason.
 */
export default function PersonView({ initial }: { initial: Initial }) {
  return (
    <Screen>
      <Link href="/friends" className="-ml-1 mb-2 inline-flex h-11 items-center gap-1 pr-3 font-medium text-accent">
        <svg width="12" height="20" viewBox="0 0 12 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2 2 10l8 8" />
        </svg>
        Friends
      </Link>
      {initial.kind === "pick" ? (
        <PickFirst name={initial.name} suggestion={initial.suggestion} />
      ) : initial.kind === "self" ? (
        <Self username={initial.username} name={initial.name} photo={initial.photo} />
      ) : (
        <Someone initial={initial.person} />
      )}
    </Screen>
  );
}

function Header({ name, username, photo }: { name: string; username: string; photo: string | null }) {
  return (
    <header className="mt-4 mb-6 flex flex-col items-center text-center">
      <Avatar name={name} username={username} photo={photo} size={88} />
      <h1 className="mt-3 line-clamp-2 text-2xl leading-tight font-bold tracking-tight">{name}</h1>
      <p className="text-muted">@{username}</p>
    </header>
  );
}

function Self({ username, name, photo }: { username: string; name: string; photo: string | null }) {
  return (
    <>
      <Header name={name} username={username} photo={photo} />
      <Box>
        <p className="font-semibold">Hey, it&apos;s you!</p>
        <p className="mt-1 text-muted">
          This is your link. When a friend opens it, they land right here and can add you in one tap.
        </p>
        <div className="mt-4">
          <ShareButton username={username} />
        </div>
      </Box>
    </>
  );
}

/** Someone else, and the one thing you can do about them from here. */
function Someone({ initial }: { initial: Person }) {
  const router = useRouter();
  const [person, setPerson] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(action: PairAction) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await friendAction({ username: person.username, key: person.key }, action);
      if (r.ok) {
        setPerson((p) => ({ ...p, relation: r.value.relation }));
        // The dot on the Friends tab: an accept or a decline here answers a waiting request.
        setWaiting(r.value.overview.incoming.length);
        // Friends now: the page shows their lists instead. Any answer also changes the Friends tab, whose copy the
        // router keeps for 30 seconds (issue 294): the refresh drops it.
        router.refresh();
      } else {
        setError(r.error);
        // Things may have changed (they renamed, or lost the feature): ask the page again.
        router.refresh();
      }
    } catch {
      setError("Couldn't do that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const byRelation: Record<Person["relation"], ReactNode> = {
    // The question a shared link asks: the one thing to do here, with the one button that does it.
    none: (
      <>
        <h2 className="text-lg font-semibold">Send {person.name} a friend request?</h2>
        <p className="mt-1 text-muted">Once they say yes, you can peek at each other&apos;s lists and reviews.</p>
        <div className="mt-4">
          <BigButton primary onClick={() => act("send")} disabled={busy}>
            Add friend
          </BigButton>
        </div>
      </>
    ),
    requested: (
      <>
        <p className="font-semibold">Request sent!</p>
        <p className="mt-1 text-muted">Now we wait for them to say yes. You&apos;ll see their lists once they do.</p>
        <div className="mt-4">
          <BigButton onClick={() => act("cancel")} disabled={busy} label={`Cancel request to ${person.name}`}>
            Cancel request
          </BigButton>
        </div>
      </>
    ),
    incoming: (
      <>
        <p className="font-semibold">{person.name} wants to be friends</p>
        <p className="mt-1 text-muted">Say yes and you can see each other&apos;s lists and reviews.</p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <BigButton onClick={() => act("decline")} disabled={busy} label={`Decline ${person.name}`}>
            Decline
          </BigButton>
          <BigButton primary onClick={() => act("accept")} disabled={busy} label={`Accept ${person.name}`}>
            Accept
          </BigButton>
        </div>
      </>
    ),
    // Only for a moment: friends now, and the page is on its way to their lists.
    friends: (
      <>
        <p className="font-semibold">You&apos;re friends!</p>
        <div className="mt-4">
          <BigButton primary onClick={() => router.refresh()}>
            See their lists
          </BigButton>
        </div>
      </>
    ),
  };

  return (
    <>
      <Header name={person.name} username={person.username} photo={person.photo} />
      {error && (
        <p role="alert" className="mb-4 rounded-xl bg-surface px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}
      <Box>{byRelation[person.relation]}</Box>
    </>
  );
}

/** A reader with no username yet: one first, as the Friends tab asks. Saving it opens the person the link names. */
function PickFirst({ name, suggestion }: { name: string; suggestion: string | null }) {
  const router = useRouter();
  return (
    <Box>
      <h1 className="text-lg font-semibold">First, pick a username</h1>
      <p className="mt-1 text-muted">
        Someone sent you their Potato link. Pick a username of your own, and then you can add them. Friends find you by
        your name, <span className="text-foreground">{name}</span>, or by your username.
      </p>
      <div className="mt-4">
        <UsernameForm
          start={suggestion ?? ""}
          suggestion={suggestion}
          save={pickFirstUsernameAction}
          saveLabel="Save username"
          onSaved={() => router.refresh()}
        />
      </div>
    </Box>
  );
}

function Box({ children }: { children: ReactNode }) {
  return <section className="rounded-2xl bg-surface p-4">{children}</section>;
}

function BigButton({
  children,
  onClick,
  disabled,
  primary,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  label?: string;
}) {
  const look = primary ? "bg-accent text-black font-semibold" : "bg-surface-raised font-medium";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`min-h-12 w-full rounded-xl px-4 disabled:opacity-50 ${look}`}
    >
      {children}
    </button>
  );
}
