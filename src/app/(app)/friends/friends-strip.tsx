"use client";

import Link from "next/link";
import { useId, type ReactNode } from "react";
import type { Person } from "@/core/friends/friends";
import { Avatar } from "../_components/avatar";

/**
 * The friends area at the top of the Friends tab (issue 227): a row of your newest friends (core picks them:
 * FriendsOverview.recent), each opening their lists, and an All control that opens every friend in a list right
 * under the row, where each can be opened or removed. All opens in place, not on a page of its own: the tab stays
 * one screen, the row stays put above the list, and closed (how the tab opens) the area is one short row, which
 * leaves the room below it for what comes next on this tab.
 *
 * The screen holds whether All is open and renders the list (`children`), so the list's rows are the screen's own.
 */
export function FriendsStrip({
  recent,
  count,
  open,
  onToggle,
  children,
}: {
  recent: Person[];
  /** How many friends you have in all. */
  count: number;
  open: boolean;
  onToggle: () => void;
  /** Every friend, shown while All is open. */
  children: ReactNode;
}) {
  const headingId = useId();
  const listId = useId();
  return (
    <section aria-labelledby={headingId} className="mb-6">
      <div className="mb-1 flex items-center justify-between px-1">
        <h2 id={headingId} className="text-xs font-semibold tracking-wide text-muted uppercase">
          Friends <span className="font-normal">({count})</span>
        </h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={listId}
          aria-label={open ? "Hide all friends" : "All friends"}
          className="-mr-2 flex min-h-11 items-center gap-1 px-2 text-sm font-medium text-accent"
        >
          {open ? "Hide" : "All"}
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={open ? "rotate-180" : ""}>
            <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
          </svg>
        </button>
      </div>
      <ul className="grid grid-cols-5 gap-1">
        {recent.map((p) => (
          <li key={p.username} className="min-w-0">
            <Link
              href={`/friends/${p.username}`}
              aria-label={`${p.name}'s lists`}
              className="flex min-h-11 flex-col items-center gap-1 rounded-xl px-0.5 py-1 active:bg-surface"
            >
              <Avatar name={p.name} username={p.username} photo={p.photo} size={56} />
              <span aria-hidden className="w-full truncate text-center text-xs">
                {p.name}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div id={listId} hidden={!open} className="mt-3 divide-y divide-hairline overflow-hidden rounded-2xl bg-surface">
        {open && children}
      </div>
    </section>
  );
}
