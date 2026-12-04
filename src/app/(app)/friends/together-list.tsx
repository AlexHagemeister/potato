"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
// Types only: "@/core/friends" also exports the server reads.
import type { SharedTitle, SharedWith } from "@/core/friends";
import { Avatar } from "../_components/avatar";
import { Poster } from "../_components/poster";
import { watchTogetherAction } from "./together-actions";

type Loaded = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; titles: SharedTitle[] };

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
 * opens the title's card. There is no share button: seeing the match is the point, and you take it from there with
 * your friend however you like (Alex, on PR 300). Core decides which titles show and in what order (core/friends
 * together.ts).
 *
 * Part of the Friends screen, which loads only for an account with the feature (extra-screen.tsx, issue 262). It reads its own
 * data when it mounts; the screen remounts it when your friends change, so an unfriend or an accept shows at once.
 */
export default function TogetherList({ hasFriends }: { hasFriends: boolean }) {
  const headingId = useId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });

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
          <Row key={`${t.mediaType}:${t.tmdbId}`} title={t} />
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
    </section>
  );
}

function Row({ title: t }: { title: SharedTitle }) {
  const name = t.title ?? "Title unavailable";
  const kind = t.mediaType === "movie" ? "Movie" : "Series";
  return (
    <li>
      <Link href={`/title/${t.mediaType}/${t.tmdbId}`} prefetch={false} className="flex items-center gap-3 px-3 py-3 active:bg-surface-raised">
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
    </li>
  );
}

function Note({ children, plain }: { children: ReactNode; plain?: boolean }) {
  return <p className={plain ? "px-1 text-sm text-muted" : "rounded-2xl bg-surface px-4 py-3 text-sm text-muted"}>{children}</p>;
}
