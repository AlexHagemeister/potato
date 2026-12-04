"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
// Types only: "@/core/friends" also exports the server reads.
import type { SharedTitle, SharedWith } from "@/core/friends";
import { titlePath, togetherMessage } from "@/core/friends/together-share";
import { Avatar } from "../_components/avatar";
import { Poster } from "../_components/poster";
import { watchTogetherAction } from "./together-actions";

type Loaded = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; titles: SharedTitle[] };
type Shown = { kind: "idle" } | { kind: "copied" } | { kind: "manual"; text: string };

/** The most friends' pictures a row stacks. The names still list everyone. */
const MAX_FACES = 3;

/** "Amy", "Amy and Bo", "Amy, Bo, and Cy", "Amy, Bo, and 3 more". */
export function friendNames(friends: SharedWith[]): string {
  const names = friends.map((f) => f.name);
  if (names.length <= 2) return names.join(" and ");
  if (names.length === 3) return `${names[0]}, ${names[1]}, and ${names[2]}`;
  return `${names[0]}, ${names[1]}, and ${names.length - 2} more`;
}

/**
 * Watch together (issue 285): the titles on your Watchlist that are also on a friend's, with those friends. Each row
 * opens the title's card, and its button hands a message to the share sheet (or copies it where there is none, as
 * the username share does) with a link to the card. Core decides what is shared and in what order (core/friends
 * together.ts), and the message's words are core's (togetherMessage).
 *
 * Part of the Friends screen, which loads only for an account with the feature (extra-screen.tsx, issue 262). It reads its own
 * data when it mounts; the screen remounts it when your friends change, so an unfriend or an accept shows at once.
 */
export default function TogetherList({ hasFriends }: { hasFriends: boolean }) {
  const headingId = useId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [shown, setShown] = useState<Shown>({ kind: "idle" });

  useEffect(() => {
    if (!hasFriends) return;
    let live = true;
    watchTogetherAction()
      .then((titles) => live && setLoaded(titles ? { kind: "ready", titles } : { kind: "failed" }))
      .catch(() => live && setLoaded({ kind: "failed" }));
    return () => {
      live = false;
    };
  }, [hasFriends]);

  function share(t: SharedTitle) {
    const text = togetherMessage(t.title, `${window.location.origin}${titlePath(t)}`);
    setShown({ kind: "idle" });
    // Called straight from the tap, with nothing awaited first: Safari opens the sheet only from a user's tap. The link
    // goes inside the text only, so Messages doesn't show it twice.
    if (typeof navigator.share === "function") {
      navigator.share({ text }).catch((err: unknown) => {
        // Closing the sheet without sending is no failure.
        if (err instanceof DOMException && err.name === "AbortError") return;
        void copy(text);
      });
      return;
    }
    void copy(text);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setShown({ kind: "copied" });
    } catch {
      setShown({ kind: "manual", text });
    }
  }

  let body;
  if (!hasFriends) {
    body = <Note plain>Once you have friends, anything on both your Watchlist and theirs lands here. Couch plans, sorted.</Note>;
  } else if (loaded.kind === "loading") {
    body = <Note>Digging for matches…</Note>;
  } else if (loaded.kind === "failed") {
    body = <Note>Couldn&apos;t load this right now. Try again in a bit.</Note>;
  } else if (loaded.titles.length === 0) {
    body = <Note>Nothing on both your Watchlist and a friend&apos;s yet. Keep sorting, a match will sprout.</Note>;
  } else {
    body = (
      <ul className="divide-y divide-hairline overflow-hidden rounded-2xl bg-surface">
        {loaded.titles.map((t) => (
          <Row key={`${t.mediaType}:${t.tmdbId}`} title={t} onShare={() => share(t)} />
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby={headingId} className="mt-2 mb-6">
      <h2 id={headingId} className="mb-1 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Watch together
      </h2>
      <p className="mb-2 px-1 text-sm text-muted">On your Watchlist and a friend&apos;s.</p>
      {body}
      <p role="status" className="mt-2 text-center text-sm text-muted empty:hidden">
        {shown.kind === "copied" ? "Copied! Paste it into a message to your friend." : ""}
      </p>
      {shown.kind === "manual" && (
        <div className="mt-2 rounded-xl bg-surface-raised p-3 text-sm">
          <p className="text-muted">Couldn&apos;t copy it. Here it is to copy yourself:</p>
          <p className="mt-1 break-words select-all">{shown.text}</p>
        </div>
      )}
    </section>
  );
}

function Row({ title: t, onShare }: { title: SharedTitle; onShare: () => void }) {
  const name = t.title ?? "Title unavailable";
  const kind = t.mediaType === "movie" ? "Movie" : "Series";
  return (
    <li className="flex items-center gap-2 px-3 py-3">
      <Link href={titlePath(t)} prefetch={false} className="flex min-w-0 flex-1 items-center gap-3">
        <Poster url={t.posterUrl} title={name} width={44} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 leading-snug font-semibold">{name}</p>
          <p className="text-sm text-muted">{[t.year, kind].filter(Boolean).join(" · ")}</p>
          <p className="mt-1 flex items-center gap-2">
            <span aria-hidden className="flex shrink-0 -space-x-1.5">
              {t.friends.slice(0, MAX_FACES).map((f) => (
                <span key={f.username} className="rounded-full ring-2 ring-surface">
                  <Avatar username={f.username} name={f.name} photo={f.photo} size={22} />
                </span>
              ))}
            </span>
            <span className="truncate text-sm">{friendNames(t.friends)}</span>
          </p>
        </div>
      </Link>
      <button
        type="button"
        onClick={onShare}
        aria-label={`Ask ${friendNames(t.friends)} to watch ${name} together`}
        className="flex size-11 shrink-0 items-center justify-center rounded-full text-accent active:bg-surface-raised"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
          <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
        </svg>
      </button>
    </li>
  );
}

function Note({ children, plain }: { children: ReactNode; plain?: boolean }) {
  return <p className={plain ? "px-1 text-sm text-muted" : "rounded-2xl bg-surface px-4 py-3 text-sm text-muted"}>{children}</p>;
}
