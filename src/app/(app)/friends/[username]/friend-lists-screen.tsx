"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { DEFAULT_FILTER_CHOICE, filterChoiceToParams, isDefaultFilterChoice, type FilterChoice } from "@/core/filters";
// Type only from "@/core/lists": that index also exports the server reads, and a value import would put the
// database schema in the page's bundle.
import type { Person } from "@/core/friends/friends";
import type { ListSort } from "@/core/library/types";
import type { ListRow, ListRowsPage } from "@/core/lists";
import { listFromParam } from "@/core/lists/params";
import { listSortsToParams, type ListSorts } from "@/core/lists/sort";
import { formatTitleKey } from "@/core/title-id";
import type { ListStatus } from "@/core/types";
import { Avatar } from "../../_components/avatar";
import { FilterControl } from "../../_components/filter-control";
import { ListRowView } from "../../_components/list-row";
import { SortControl } from "../../_components/sort-control";
import { Screen } from "../../_shell/screen";
import { missedRow, readFromTop } from "../../lists/catch-up";
import { loadMoreFriendListAction } from "./actions";

/** The lists, in the order the Lists tab shows them. */
const TABS: { status: ListStatus; label: string }[] = [
  { status: "watchlist", label: "Watchlist" },
  { status: "seen", label: "Seen" },
  { status: "passed", label: "Passed" },
];

const EMPTY: Record<ListStatus, (name: string) => string> = {
  watchlist: (name) => `${name} has nothing on their Watchlist yet`,
  seen: (name) => `${name} hasn't rated anything yet`,
  passed: (name) => `${name} hasn't passed on anything yet`,
};

/** Where the scroll position is kept, in the history entry's state, so Back from a card lands on the same rows. */
const SCROLL_KEY = "potatoFriendListsScroll";

/**
 * Rows added to a list with Show more: where they start (the first page's cursor) and where they end. `whole`: the
 * list was read again from its top (issue 205), so the rows stand for the first page too.
 */
type More = { from: string; rows: ListRow[]; nextCursor: string | null; whole?: true };

/**
 * The rows Show more added, by friend, filters, and sorts, kept while the app stays open, so Back from a card finds
 * the list as long as it was left. Written only by a tap in the browser, so on the server it is always empty.
 */
const keptMore = new Map<string, Partial<Record<ListStatus, More>>>();

/** The address for a friend's list, the filters, and each list's sort, so a reload and Back reopen them. */
function friendUrl(username: string, status: ListStatus, filters: FilterChoice, sorts: ListSorts): string {
  const params = new URLSearchParams({ ...filterChoiceToParams(filters), ...listSortsToParams(sorts) });
  if (status !== "watchlist") params.set("list", status);
  const query = params.toString();
  return `/friends/${username}${query ? `?${query}` : ""}`;
}

/**
 * A friend's three lists, to look at. The same filters and sorts as your own lists, and no buttons: nothing here
 * can be changed. A row opens the title's normal card, with your own status and your own buttons.
 *
 * The filters and the sorts live in the address. Changing one loads the page again under it (the server reads the
 * lists, and checks again that you are friends). The page keys this screen by them, so each read starts from its
 * first pages.
 */
export function FriendListsScreen({
  friend,
  lists,
  filters: loadedFilters,
  sorts: loadedSorts,
  hasServices,
}: {
  friend: Person;
  lists: Record<ListStatus, ListRowsPage>;
  filters: FilterChoice;
  sorts: ListSorts;
  /** Whether you have picked streaming services: "On my services" means yours, here too. */
  hasServices: boolean;
}) {
  const router = useRouter();
  const active = listFromParam(useSearchParams().get("list"));
  // What the controls show: the loaded choice, or the one a running load is for.
  const [filters, setFilters] = useState(loadedFilters);
  const [sorts, setSorts] = useState(loadedSorts);
  const [loading, startLoad] = useTransition();
  // Rows added with Show more, after the server's first page. Kept rows are used only where they still follow on from
  // the first page (its cursor is the one they were loaded from): a list that changed since starts again.
  const moreKey = JSON.stringify([friend.key, loadedFilters, loadedSorts]);
  const [more, setMore] = useState<Partial<Record<ListStatus, More>>>(() => {
    const kept = keptMore.get(moreKey) ?? {};
    const out: Partial<Record<ListStatus, More>> = {};
    for (const t of TABS) if (kept[t.status] && kept[t.status]!.from === lists[t.status].nextCursor) out[t.status] = kept[t.status];
    return out;
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const first = lists[active];
  const rowsOf = (status: ListStatus) => [...(more[status]?.whole ? [] : lists[status].rows), ...(more[status]?.rows ?? [])];
  const rows = rowsOf(active);
  const nextCursor = more[active] ? more[active].nextCursor : first.nextCursor;

  function select(status: ListStatus) {
    setError(null);
    // Next's router takes the new address without a server render: all three first pages are here already.
    window.history.replaceState(null, "", friendUrl(friend.username, status, loadedFilters, loadedSorts));
  }

  function load(nextFilters: FilterChoice, nextSorts: ListSorts) {
    setError(null);
    setFilters(nextFilters);
    setSorts(nextSorts);
    startLoad(() => router.replace(friendUrl(friend.username, active, nextFilters, nextSorts), { scroll: false }));
  }

  async function showMore() {
    if (!nextCursor || loadingMore) return;
    const status = active;
    setLoadingMore(true);
    setError(null);
    const read = async (cursor: string | null): Promise<Awaited<ReturnType<typeof loadMoreFriendListAction>>> => {
      try {
        return await loadMoreFriendListAction({ username: friend.username, key: friend.key }, status, cursor, loadedFilters, first.sort);
      } catch {
        return { ok: false, error: "Couldn't load more. Try again." };
      }
    };
    const page = await read(nextCursor);
    const held = rowsOf(status);
    const have = new Set(held.map(formatTitleKey));
    const added = page.ok ? page.value.rows.filter((row) => !have.has(formatTitleKey(row))) : [];
    // A row moved to before the cursor since the last page: no later page brings it, so the list is read from its top.
    const grownTo = held.length + added.length;
    const again = page.ok && missedRow(grownTo, page.value) ? await readFromTop(grownTo, read) : null;
    setLoadingMore(false);
    const result = again ?? page;
    if (!result.ok) {
      // No longer friends: leave, since nothing here may be shown.
      if (result.gone) router.replace("/friends");
      else setError(result.error);
      return;
    }
    const from = lists[status].nextCursor;
    if (!page.ok || from === null) return;
    const grown: More = again?.ok
      ? { from, rows: again.rows, nextCursor: again.nextCursor, whole: true }
      : { ...more[status], from, rows: [...(more[status]?.rows ?? []), ...added], nextCursor: page.value.nextCursor };
    const next = { ...more, [status]: grown };
    setMore(next);
    keptMore.set(moreKey, next);
  }

  // Back from a card puts the list where it was. The position is saved as a row is tapped.
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const main = panel.current?.closest("main");
    const saved = (window.history.state as Record<string, unknown> | null)?.[SCROLL_KEY];
    if (main && typeof saved === "number") main.scrollTop = saved;
  }, []);
  function keepScroll() {
    const main = panel.current?.closest("main");
    const state = window.history.state as Record<string, unknown> | null;
    if (!main || !state) return;
    try {
      window.history.replaceState({ ...state, [SCROLL_KEY]: main.scrollTop }, "");
    } catch {
      // Safari limits history writes. Losing the position is harmless.
    }
  }

  return (
    <Screen>
      <Link href="/friends" className="-ml-1 mb-2 inline-flex h-11 items-center gap-1 pr-3 font-medium text-accent">
        <svg width="12" height="20" viewBox="0 0 12 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2 2 10l8 8" />
        </svg>
        Friends
      </Link>

      <header className="mb-4 flex items-center gap-3">
        <Avatar name={friend.name} username={friend.username} photo={friend.photo} />
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 text-2xl leading-tight font-bold tracking-tight">{friend.name}</h1>
          <p className="truncate text-sm text-muted">@{friend.username} · View only</p>
        </div>
      </header>

      <div role="tablist" aria-label={`${friend.name}'s lists`} className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-surface p-1">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            id={`friend-list-tab-${t.status}`}
            aria-selected={active === t.status}
            aria-controls="friend-list-panel"
            onClick={() => select(t.status)}
            className={`h-11 rounded-lg text-sm font-semibold ${active === t.status ? "bg-surface-raised text-foreground" : "text-muted"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex items-start gap-2">
        <div data-slot="list-filters" className="min-w-0 flex-1">
          <FilterControl value={filters} onChange={(next) => load(next, sorts)} hasServices={hasServices} busy={loading} />
        </div>
        <SortControl
          list={active}
          value={sorts[active]}
          onChange={(sort: ListSort) => load(filters, { ...sorts, [active]: sort })}
          busy={loading}
          ratingLabel="Their rating"
        />
      </div>

      <section
        ref={panel}
        id="friend-list-panel"
        role="tabpanel"
        aria-labelledby={`friend-list-tab-${active}`}
        aria-busy={loading}
        className={loading ? "opacity-50 transition-opacity" : undefined}
        onClickCapture={keepScroll}
      >
        {rows.length === 0 ? (
          isDefaultFilterChoice(loadedFilters) ? (
            <div className="px-6 py-16 text-center">
              <p className="font-semibold">{EMPTY[active](friend.name)}</p>
            </div>
          ) : (
            <div className="px-6 py-16 text-center">
              <p className="font-semibold">Nothing here matches your filters</p>
              {loadedFilters.onMyServices && !hasServices ? (
                <p className="mt-1 text-sm text-muted">
                  &ldquo;On my services&rdquo; needs your streaming services.{" "}
                  <Link href="/profile" className="font-semibold text-accent">
                    Pick them in Profile
                  </Link>
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted">Try fewer filters.</p>
              )}
              <button
                type="button"
                onClick={() => load({ ...DEFAULT_FILTER_CHOICE, genres: [] }, sorts)}
                disabled={loading}
                className="mt-4 h-11 rounded-full bg-surface-raised px-5 text-sm font-semibold"
              >
                Clear filters
              </button>
            </div>
          )
        ) : (
          <ul>
            {rows.map((row) => (
              <ListRowView key={formatTitleKey(row)} row={row} showImdb={first.sort.startsWith("imdb_")} />
            ))}
          </ul>
        )}

        {nextCursor && (
          <button
            type="button"
            onClick={showMore}
            disabled={loadingMore || loading}
            className="mt-4 h-11 w-full rounded-xl bg-surface font-medium disabled:text-muted"
          >
            {loadingMore ? "Loading…" : "Show more"}
          </button>
        )}
        {error && (
          <p role="alert" className="mt-3 text-center text-sm text-muted">
            {error}
          </p>
        )}
      </section>
    </Screen>
  );
}
