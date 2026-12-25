"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_FILTER_CHOICE,
  filterChoiceFromParams,
  filterChoiceToParams,
  isDefaultFilterChoice,
  sameFilterChoice,
  type FilterChoice,
} from "@/core/filters";
import type { ActionOutcome, ListSort, TitleRecord } from "@/core/library/types";
// Not from "@/core/lists": that index also exports the server reads, and
// importing it would put the database schema in every page's bundle.
import type { ListRow, ListRowsPage } from "@/core/lists";
import { listFromParam } from "@/core/lists/params";
import { listSortsFromParams, listSortsToParams, sameListSorts, type ListSorts } from "@/core/lists/sort";
import { formatTitleKey, toTitleId } from "@/core/title-id";
import type { ListStatus, TitleId } from "@/core/types";
import { FilterControl } from "../_components/filter-control";
import { rememberSeenSort } from "../_shell/seen-sort-memory";
import { SortControl } from "../_components/sort-control";
import { msSinceTitleWrite, startTitleChange, whenTitleWritesSettled } from "../library-changes";
import { displayTitle, ListRowView, subtitleOf } from "../_components/list-row";
import { ReviewNote } from "../_components/review-note";
import { RatingSheet } from "../_components/rating-sheet";
import { Screen, ScreenTitle } from "../_shell/screen";
import {
  finishSave,
  getLiveReload,
  getSaving,
  getServerSaving,
  getServerShown,
  getShown,
  savesStartedCount,
  seedShown,
  setLiveReload,
  showLoaded,
  clearListsStale,
  listsStale,
  markListsStale,
  placeTitle,
  rowAsRecord,
  showMoved,
  sortsOf,
  startSave,
  subscribeSaving,
  subscribeShown,
  titlesSaving,
  updateLists,
  wasShown,
  withSaves,
  type ActedOn,
  type ListState,
  type Lists,
  type Shown,
} from "./shown";
import { SAVE_LIMIT_MS } from "@/lib/post-save";
import {
  bounded,
  editSheet,
  listsSeenSheet,
  listsUndo,
  listsWatchlist,
  NO_ANSWER_SAVE,
  NO_ANSWER_UNDO,
  type SheetSaves,
  type TitleSave,
} from "../title-saves";
import { loadListsAction, loadMoreAction } from "./actions";
import { catchUpFor, MAX_REREADS, missedRow, refillJobs, type Refill } from "./catch-up";
import type { ActionResult } from "./saves";
import { failedUndoToast, settleSave, type WriteResult } from "./settle";
import { undoAfterFailedUndo } from "@/core/undo-offer";

/** The lists, in the order VISION names them under Navigation. */
const TABS: { status: ListStatus; label: string }[] = [
  { status: "watchlist", label: "Watchlist" },
  { status: "seen", label: "Seen" },
  { status: "passed", label: "Passed" },
];

const EMPTY: Record<ListStatus, { title: string; note: string }> = {
  watchlist: { title: "Nothing on your Watchlist yet", note: "Tap Watchlist on a card to save a title for later." },
  seen: { title: "Nothing rated yet", note: "Tap Seen it on a card, or mark a Watchlist title as seen." },
  passed: { title: "Nothing passed yet", note: "Titles you pass on land here." },
};

/** How long the Undo toast stays up. */
const TOAST_MS = 5000;

const keyOf = formatTitleKey;

const SAVE_FAILED = "Couldn't save. Try again.";
/** A save that got no answer before the screen's wait ran out: the deck's and the title card's words (issue 212). */
const SAVE_UNANSWERED = "Couldn't save. Check your connection.";
/** An Undo that got no answer, offered again beside it: the title card's words for the same case. */
const UNDO_FAILED = "Couldn't undo. Check your connection.";
const LOAD_FAILED = "Couldn't load more. Try again.";
const FILTER_FAILED = "Couldn't load your lists. Try again.";
const CATCH_UP_FAILED = "Couldn't load your latest changes. Open Lists again to retry.";

/** What the rows are loaded under: the filters (all three lists) and each list's sort. */
type View = { filters: FilterChoice; sorts: ListSorts };

/**
 * Where the list's scroll position is kept, in the history entry's state. It is written as the screen is left by a
 * link (a row's card, a tab), so Back, and a reload, land on the same rows.
 */
const SCROLL_KEY = "potatoListsScroll";

/** Space between the Undo toast's top edge and a row it is kept clear of. */
const TOAST_CLEARANCE = 12;

/** The address for a list, the filters, and each list's sort, so a reload reopens them. */
function listsUrl(status: ListStatus, filters: FilterChoice, sorts: ListSorts): string {
  const params = new URLSearchParams({ ...filterChoiceToParams(filters), ...listSortsToParams(sorts) });
  if (status !== "watchlist") params.set("list", status);
  const query = params.toString();
  return query ? `/lists?${query}` : "/lists";
}

/**
 * Calls a server action (one of the tab's reads) and never rejects. A call that
 * fails outright (offline, a dropped connection) resolves as a failure with
 * `outage` as its words, so every caller handles one shape.
 */
async function call<T>(action: () => Promise<ActionResult<T>>, outage = SAVE_FAILED): Promise<ActionResult<T>> {
  try {
    return await action();
  } catch {
    return { ok: false, error: outage };
  }
}

/**
 * The Lists writes not yet answered, from this screen or one Back left behind. A reload waits for them before it
 * reads, so it never reads lists older than a write it would then show over. Each write is its own request, sent
 * when it is made (title-saves.ts, issue 113), so several can be on their way at once.
 */
const writesInFlight = new Set<Promise<unknown>>();

/** How long after coming up with the page the lists are read again (the title card's rule, title-screen.tsx). */
const READ_AFTER_LOAD_MS = 2000;
// Whether that read has been made for this document. Back mounts the screen again on the address the document
// opened on, and a second read there would drop the Show more pages of a scrolled list for a moment.
let readAfterLoadDone = false;

async function writesSettled() {
  while (writesInFlight.size > 0) await Promise.allSettled([...writesInFlight]);
}

/** How long a filter load may take before it counts as failed, so a dead connection can't leave it hanging. */
const FILTER_TIMEOUT_MS = 15_000;

/** The action, or a rejection once FILTER_TIMEOUT_MS passes. */
function timed<T>(action: () => Promise<T>): () => Promise<T> {
  return () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), FILTER_TIMEOUT_MS);
    });
    return Promise.race([action(), timeout]).finally(() => clearTimeout(timer));
  };
}

/**
 * Writes the address for a list, the filters, and the sorts, so Back from a card and a reload reopen them. Next's
 * router takes the new address without a server render, so it works offline. The rows on screen are this screen's
 * own state, not the router's copy of the page.
 */
function writeAddress(status: ListStatus, view: View) {
  window.history.replaceState(null, "", listsUrl(status, view.filters, view.sorts));
}

/**
 * Sets one key in the history entry's state. Next's own state rides along (it carries `__NA`), so Next passes the
 * write straight through and the address doesn't change.
 */
function keepHistoryState(key: string, value: number) {
  const state = window.history.state as Record<string, unknown> | null;
  if (!state || state[key] === value) return;
  try {
    window.history.replaceState({ ...state, [key]: value }, "");
  } catch {
    // Safari limits history writes. Losing the position is harmless.
  }
}

function toLists(pages: Record<ListStatus, ListRowsPage>): Lists {
  const out = {} as Lists;
  for (const { status } of TABS) {
    out[status] = { rows: pages[status].rows, nextCursor: pages[status].nextCursor, sort: pages[status].sort };
  }
  return out;
}

// Where a changed row lands is one rule, in core (applyTitleRecord, through shown.ts: placeTitle and showMoved).
// This screen never places a row itself (issue 119).
/** A list with the next page added, skipping rows it already shows. A page read in another order changes nothing. */
function appendPage(list: ListState, page: ListRowsPage): ListState {
  if (page.sort !== list.sort) return list;
  const have = new Set(list.rows.map(keyOf));
  return { ...list, rows: [...list.rows, ...page.rows.filter((r) => !have.has(keyOf(r)))], nextCursor: page.nextCursor };
}

/** Called as a read is sent. The answer says, once the read lands, whether a write from this phone overlapped it. */
function watchWrites(): () => boolean {
  const underWay = msSinceTitleWrite() === 0;
  const startedAt = savesStartedCount();
  return () => underWay || savesStartedCount() !== startedAt;
}

/**
 * Adds the page to the rows on screen. True when they miss a row it says they should hold (issue 205), so the list
 * is read again. A write that overlapped the page's read (`overlapped`) makes the two counts differ with nothing
 * missing, so the next page checks instead, or after the last page the next visit to Lists.
 */
function addPage(status: ListStatus, page: ListRowsPage, overlapped: boolean): boolean {
  updateLists((prev) => ({ ...prev, [status]: appendPage(prev[status], page) }));
  const list = getShown()?.lists[status];
  if (!list || list.sort !== page.sort || !missedRow(list.rows.length, page)) return false;
  // Stale until a read from the top lands, so one that fails is made again when the connection comes back.
  if (!overlapped || page.nextCursor === null) markListsStale();
  return !overlapped;
}
interface Toast {
  id: number;
  message: string;
  undo?: () => Promise<void>;
  /** The row the toast is about (the one edited, or the one now in a moved row's place), kept clear of it. */
  keep?: string;
}

type Sheet = { mode: "markSeen" | "edit"; row: ListRow };

export function ListsScreen({
  userId,
  renderId,
  lists: fromServer,
  filters: filtersFromServer,
  hasServices,
}: {
  /** The signed-in user. The rows kept for Back belong to one user (see shown.ts). */
  userId: string;
  /** Names this server render. Back restores a render with the id it had (see shown.ts). */
  renderId: string;
  lists: Record<ListStatus, ListRowsPage>;
  /** The filters the server loaded `lists` with (from the address it rendered). */
  filters: FilterChoice;
  hasServices: boolean;
}) {
  // The address names the list, the filters (issue 67), and each list's sort. This screen writes it directly
  // (writeAddress), so the rows it shows can be for older filters or sorts than the address names (Back to an entry
  // whose filters or sorts were changed). Those rows are used only when they were loaded under the address's filters
  // and sorts. Otherwise the screen loads the rows for the address.
  const searchParams = useSearchParams();
  const addressList = listFromParam(searchParams.get("list"));
  const addressFilters = filterChoiceFromParams(searchParams);
  const addressSorts = listSortsFromParams(searchParams);

  // The rows: the server's for a render not shown yet, else the ones this screen showed last (issue 76).
  const fromRender = useMemo<Shown>(
    () => ({ userId, filters: filtersFromServer, lists: toLists(fromServer) }),
    [userId, filtersFromServer, fromServer],
  );
  const stored = useSyncExternalStore(subscribeShown, getShown, getServerShown);
  const restored = stored !== null && stored.userId === userId && wasShown(renderId);
  // A fresh render shows, from its first paint, the Lists saves its server read may be older than (shown.ts).
  const fresh = useMemo<Shown>(() => ({ ...fromRender, lists: withSaves(userId, fromRender.lists) }), [fromRender, userId]);
  const shown = restored ? stored : fresh;
  // A restored copy whose kept rows are stale (a change of the user's own they couldn't take, such as a Discover sort),
  // or that came up while a title write was still on its way (a title card's save, the tab tapped at once), would show
  // the lists without it. So it shows placeholder rows until the writes have settled and the rows have been read again
  // (the check below). A fresh render reads again behind its rows. Decided on mount, and for each fresh render after (catch-up.ts).
  const catchUpNow = () => catchUpFor({ restored, stale: listsStale(), msSinceWrite: msSinceTitleWrite() });
  const [arrival, setArrival] = useState(() => ({ catchUp: catchUpNow() }));
  const [catchingUp, setCatchingUp] = useState(arrival.catchUp === "placeholders");
  useEffect(() => {
    if (wasShown(renderId) && getShown()?.userId === userId) return;
    seedShown(renderId, fromRender);
  }, [renderId, userId, fromRender]);
  const lists = shown.lists;
  // The filters and sorts the rows on screen were loaded under. A failed load falls back to them.
  const loaded = shown.filters;
  const loadedSorts = sortsOf(lists);
  const loadedView: View = { filters: loaded, sorts: loadedSorts };
  const shownFits = sameFilterChoice(loaded, addressFilters) && sameListSorts(loadedSorts, addressSorts);
  // The filters and sorts the controls show: the loaded ones, or the ones a running load is for.
  const [filters, setFilters] = useState(addressFilters);
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);
  const [sorts, setSorts] = useState(addressSorts);
  const sortsRef = useRef(sorts);
  useEffect(() => {
    sortsRef.current = sorts;
  }, [sorts]);
  const [active, setActive] = useState(addressList);
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  // A filter load to run (see the effect below): for a filter or sort change, or on mount for the address's filters
  // and sorts when the rows have others. While it is set, the rows stay dimmed. If it fails, the screen goes back to
  // `fallback`, the filters and sorts of the rows it still shows.
  const [due, setDue] = useState<(View & { fallback: View }) | null>(() =>
    shownFits ? null : { filters: addressFilters, sorts: addressSorts, fallback: loadedView },
  );
  const filtering = due !== null;
  const filteringRef = useRef(filtering);
  useEffect(() => {
    filteringRef.current = filtering;
  }, [filtering]);
  // A link on this screen was tapped, so a navigation away may be under way. A filter load that settles meanwhile
  // must not write the address: Next would take that write as a navigation and drop the one the tap started.
  const leaving = useRef(false);
  // A reload a stale write asked for while a filter load ran. It runs if that load fails.
  const reloadWanted = useRef(false);
  const [refill, setRefill] = useState<Refill | null>(null);
  const refillRef = useRef(refill);
  useEffect(() => {
    refillRef.current = refill;
  }, [refill]);
  // Counts list loads, so a slower, older load never overwrites a newer one,
  // or the server data a navigation brought in meanwhile. `restarts` counts the times the screen starts over.
  // (Writes are counted in shown.ts, across mounts, so a reload that read before one of them can tell.)
  const loadSeq = useRef(0);
  const [restarts, setRestarts] = useState(0);
  useEffect(() => {
    loadSeq.current++;
    leaving.current = false;
  }, [restarts]);
  // Show more, a refill or a filter load that settles once the screen is gone changes nothing. A save still lands,
  // in the rows at module scope (updateLists), and so does the reload a stale save asks for, so Back shows them.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The render and address last seen. A new render (a refresh after a change on a card, the Lists tab while on
  // Lists, Back between two Lists entries) or an address this screen didn't write (the Lists tab while on Lists,
  // when Next reuses its copy of the page) starts the screen over on the list and filters the address names, with
  // the rows `shown` picks for the render.
  const addressKey = searchParams.toString();
  const [seen, setSeen] = useState({ renderId, address: addressKey });
  if (renderId !== seen.renderId || addressKey !== seen.address) {
    setSeen({ renderId, address: addressKey });
    const newRender = renderId !== seen.renderId;
    // A restored copy shows the rows already kept here, so only a fresh render needs its own check.
    if (newRender && !restored) {
      setArrival({ catchUp: catchUpNow() });
      setCatchingUp(false);
    }
    const sameView = sameFilterChoice(addressFilters, filters) && sameListSorts(addressSorts, sorts);
    // This screen's own writes name the list, filters, and sorts it already shows.
    if (newRender || addressList !== active || !sameView) setActive(addressList);
    if (newRender || !sameView) {
      setFilters(addressFilters);
      setSorts(addressSorts);
      setRefill(null);
      setDue(shownFits ? null : { filters: addressFilters, sorts: addressSorts, fallback: loadedView });
      setRestarts((n) => n + 1);
    }
  }
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Rows with a save under way, from this screen or one left behind (shown.ts, issue 156). Their buttons stay disabled
  // until it answers.
  const saving = useSyncExternalStore(subscribeSaving, getSaving, getServerSaving);
  const pending = useMemo(() => titlesSaving(userId, saving), [userId, saving]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const toastSeq = useRef(0);
  const show = (message: string, undo?: () => Promise<void>, keep?: string) =>
    setToast({ id: ++toastSeq.current, message, undo, keep });

  // The toast sits over the bottom of the list (issue 68). The spacer below the list leaves room to scroll any
  // row clear of it, and the row the toast is about is scrolled clear as it appears, so a saved rating or the
  // next row's button is never left under it.
  const panel = useRef<HTMLElement>(null);
  const toastEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const main = panel.current?.closest("main");
    if (!toast?.keep || !main || !toastEl.current) return;
    const row = [...main.querySelectorAll<HTMLElement>("li[data-title-key]")].find((li) => li.dataset.titleKey === toast.keep);
    if (!row) return;
    const overlap = row.getBoundingClientRect().bottom - (toastEl.current.getBoundingClientRect().top - TOAST_CLEARANCE);
    if (overlap <= 0) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    main.scrollBy({ top: overlap, behavior: reduce ? "auto" : "smooth" });
  }, [toast]);

  // Back to this screen (or a reload) puts the list where it was, once rows for the address show: at once when the
  // rows fit the address, or when the load for the address settles. The position is saved when a scroll
  // ends and when a link is tapped, so it is always the latest. (A write while the page unloads for a reload is not
  // kept, so it can't wait until then.) Back keeps rows added with Show more, but a reload doesn't fetch them again,
  // so after a reload a position past them clamps.
  const scrollDue = useRef<number | null | undefined>(undefined);
  useLayoutEffect(() => {
    const main = panel.current?.closest("main");
    if (!main) return;
    if (scrollDue.current === undefined) {
      const saved = (window.history.state as Record<string, unknown> | null)?.[SCROLL_KEY];
      scrollDue.current = typeof saved === "number" ? saved : null;
    }
    if (scrollDue.current === null || filtering || catchingUp) return;
    main.scrollTop = scrollDue.current;
    scrollDue.current = null;
    // catchingUp: the rows first render once the placeholders go.
  }, [lists, filtering, catchingUp]);

  useEffect(() => {
    const main = panel.current?.closest("main");
    // Placeholder rows are shorter than the list: a scroll while they show would save a position the rows don't have.
    if (!main || catchingUp) return;
    // A position not applied yet (rows for the address still loading) is still the one to keep.
    const save = () => keepHistoryState(SCROLL_KEY, typeof scrollDue.current === "number" ? scrollDue.current : main.scrollTop);
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest("a[href]")) return;
      save();
      leaving.current = true;
    };
    // Once per scroll, after it settles: Safari limits how often history can be written.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!leaving.current) save();
      }, 250);
    };
    document.addEventListener("click", onClick, true);
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", onClick, true);
      main.removeEventListener("scroll", onScroll);
    };
    // catchingUp: positions are saved again once the rows show.
  }, [catchingUp]);

  /** A write failed. Say why, and reload the lists when the title changed elsewhere. */
  function failed(result: { error: string; stale?: boolean }) {
    show(result.error);
    if (result.stale) void reload();
  }

  /**
   * Loads the first page of every list again under the current filters. Rows
   * past the first page (loaded with Show more) are fetched again, so the
   * reload doesn't drop them. False only when its read failed; true when it
   * landed, or another load or screen took it over. `rereads`: see Refill.
   */
  async function reload(rereads = 0): Promise<boolean> {
    // A write still under way would land after this read, and the read's rows would undo it on screen.
    await writesSettled();
    const here = mounted.current;
    // This screen was left, and a newer Lists screen is up: it reloads instead (issue 98). Its Show more pages and
    // its own saves are its to keep, and this one's read would overwrite them.
    const live = here ? null : getLiveReload();
    if (live) {
      live();
      return true;
    }
    // A filter load under way brings fresh lists if it succeeds. If it fails, it runs this reload then.
    if (here && filteringRef.current) {
      reloadWanted.current = true;
      return true;
    }
    const seq = ++loadSeq.current;
    const writesAt = savesStartedCount();
    // On screen: the latest filters and sorts, not this closure's, since a write can come back stale after they
    // changed. After leaving (a stale save that settled late): the filters and sorts of the rows kept for Back.
    const kept = getShown();
    const using = here ? filtersRef.current : kept?.filters;
    const usingSorts = here ? sortsRef.current : kept && sortsOf(kept.lists);
    if (!using || !usingSorts) return true;
    const result = await call(() => loadListsAction(using, usingSorts), FILTER_FAILED);
    if (seq !== loadSeq.current) return true;
    if (!result.ok) return false;
    // A write made while the load ran (on this screen or a newer one, or a title card's that the kept rows were given,
    // issue 167) may have landed after the load read: its rows would undo the write. Read again instead, once the
    // Lists writes have answered (writesSettled).
    if (savesStartedCount() !== writesAt) return reload(rereads);
    // This screen was left during the read, and a newer Lists screen is up: it reloads instead, as above.
    const liveNow = mounted.current ? null : getLiveReload();
    if (liveNow) {
      liveNow();
      return true;
    }
    // The rows kept for Back can have moved on meanwhile (a fresh render, a filter or sort load). Only rows for the
    // same user, filters, and sorts land.
    const now = getShown();
    if (!now || now.userId !== userId || !sameFilterChoice(now.filters, using) || !sameListSorts(sortsOf(now.lists), usingSorts)) {
      return true;
    }
    const fresh = toLists(result.value);
    const jobs = refillJobs(now.lists, fresh, refillRef.current);
    updateLists(() => fresh);
    clearListsStale();
    // Rows past the first page are fetched again only on screen. After leaving, Back shows the first pages.
    if (mounted.current) setRefill(Object.keys(jobs).length > 0 ? { filters: using, jobs, rereads } : null);
    return true;
  }

  // This screen is the one on screen: a reload asked for by a screen already left comes here (shown.ts).
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });
  useEffect(() => setLiveReload(() => void reloadRef.current()), []);

  useEffect(() => {
    if (!refill) return;
    let cancelled = false;
    (async () => {
      let missed = false;
      for (const { status } of TABS) {
        const job = refill.jobs[status];
        if (!job) continue;
        // Page by page, until the list shows as many rows as it did before the reload.
        let cursor: string | null = job.cursor;
        let have = job.have;
        while (!cancelled && cursor && have < job.want) {
          const from: string = cursor;
          const overlapped = watchWrites();
          const result: ActionResult<ListRowsPage> = await call(
            () => loadMoreAction(status, from, refill.filters, job.sort),
            LOAD_FAILED,
          );
          if (cancelled || !result.ok) break;
          const page: ListRowsPage = result.value;
          missed = addPage(status, page, overlapped()) || missed;
          have += page.rows.length;
          cursor = page.nextCursor;
        }
      }
      if (cancelled) return;
      setRefill(null);
      if (missed && refill.rereads < MAX_REREADS) void reloadRef.current(refill.rereads + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [refill]);

  // The rows are read once more shortly after the screen came up with the page (a reload, or the app starting
  // here): a save the last page sent as it went away (title-saves' hookPageExit) can land after this page's own
  // read. One read per document, not a watch. A reload waits for this screen's saves and reads again if one was made meanwhile,
  // so it never undoes a tap on screen. Not when the page is shown again after being hidden, as the title card does:
  // every Lists save names the row it changes, so core refuses one that arrives out of order, and this read would
  // drop the Show more pages of a list someone has scrolled down.
  useEffect(() => {
    const first = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (readAfterLoadDone || first === undefined || first.name !== window.location.href) return;
    const timer = setTimeout(() => {
      readAfterLoadDone = true;
      void reloadRef.current();
    }, READ_AFTER_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);

  // Rows still marked stale when the connection comes back (a catch-up below that failed with none, issue 269): read
  // them again then. The reload clears the mark once it lands.
  useEffect(() => {
    const onOnline = () => {
      if (listsStale()) void reloadRef.current();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // A change these rows couldn't take settled while another screen showed (shown.ts, markListsStale): a title card's,
  // or Discover's (noteTitleChangeElsewhere). Or a fresh render read before a Lists save it can't replay (issue 166).
  useEffect(() => {
    if (arrival.catchUp === "none") return;
    if (arrival.catchUp === "clear") {
      clearListsStale();
      return;
    }
    // A title write settled recently or is on its way: it may have landed after this render's server read, even with
    // no rows kept to mark stale (the first Lists visit of the page). So the rows are read again once the writes have
    // settled, which holds a sort tapped just before the tab. Restored rows show placeholders meanwhile (catchingUp).
    // If the read fails or gives up, the rows show with a message, and the stale mark stays for the next visit.
    let over = false;
    let replaced = false;
    const end = (failed: boolean) => {
      if (over) return;
      over = true;
      setCatchingUp(false);
      if (failed && mounted.current) show(CATCH_UP_FAILED);
    };
    const timer = setTimeout(() => end(true), FILTER_TIMEOUT_MS);
    void whenTitleWritesSettled()
      .then(() => {
        // A newer render came up on this screen meanwhile, and does its own check.
        if (replaced && mounted.current) return true;
        markListsStale();
        return reload();
      })
      .then(
        (ok) => end(!ok),
        () => end(true),
      )
      .finally(() => clearTimeout(timer));
    return () => {
      over = true;
      replaced = true;
      clearTimeout(timer);
    };
    // Once per mount (Back, or the tab tapped within 30 seconds, brings the screen up again), and once per fresh render
    // on a screen already up: that is when the rows may be stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrival]);

  /**
   * The filter load, for a filter change or for an address the rows don't fit. Wherever `due` is set,
   * the Filters label already shows its filters and the rows are dimmed. The address is written once the load
   * settles: with the new filters if it loaded, or with `fallback`, whose rows still show, if it failed. So the
   * address never names filters the rows don't have. The list in it is the one showing then, since a tab can be
   * tapped during the load. A load that is replaced, or outlives the screen, changes nothing.
   */
  useEffect(() => {
    if (!due) return;
    let cancelled = false;
    const seq = ++loadSeq.current;
    const overlapped = watchWrites();
    void (async () => {
      const result = await call(timed(() => loadListsAction(due.filters, due.sorts)), FILTER_FAILED);
      // A newer load, server data that fits the address, or leaving the screen took over.
      if (cancelled || seq !== loadSeq.current) return;
      setDue(null);
      filteringRef.current = false;
      const settled: View = result.ok ? { filters: due.filters, sorts: due.sorts } : due.fallback;
      if (result.ok) {
        // With the Lists saves its read may be older than, as a fresh render takes them (issue 168). A load after a
        // navigation can be sent while a save is under way, read before it, and answer after it.
        showLoaded({ userId, filters: due.filters, lists: toLists(result.value) });
      } else {
        setFilters(due.fallback.filters);
        setSorts(due.fallback.sorts);
        // Now, not after the next render: the deferred reload below reads them.
        filtersRef.current = due.fallback.filters;
        sortsRef.current = due.fallback.sorts;
      }
      if (!leaving.current) writeAddress(activeRef.current, settled);
      if (result.ok) {
        reloadWanted.current = false;
        // A save replayed over the loaded rows couldn't be placed in their order, or a write that overlapped the load
        // may be missing from them (a row past their first page, issue 166): read them again.
        // Marked stale until that read lands, so one that fails is made again when the connection comes back.
        if (overlapped()) markListsStale();
        if (listsStale()) void reload();
        return;
      }
      show(result.error);
      if (reloadWanted.current) {
        reloadWanted.current = false;
        void reload();
      }
    })();
    return () => {
      cancelled = true;
    };
    // show and reload are recreated each render. Only a new `due` starts a load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due]);

  /** New filters from the control. If the load fails, the filters and sorts of the rows on screen come back. */
  function applyFilters(next: FilterChoice) {
    leaving.current = false;
    setFilters(next);
    setRefill(null);
    setDue({ filters: next, sorts, fallback: loadedView });
  }

  /**
   * A new sort for one list, from the sort control. It loads like a filter change: core sorts the whole list, so the
   * rows come from the server, never from re-sorting the pages on the phone. If the load fails, the filters and sorts
   * of the rows on screen come back.
   */
  function applySort(status: ListStatus, sort: ListSort) {
    if (sorts[status] === sort) return;
    leaving.current = false;
    const next = { ...sorts, [status]: sort };
    // The Lists tab's link carries Seen's sort from here on (seen-sort-memory.ts).
    if (status === "seen") rememberSeenSort(sort);
    setSorts(next);
    setRefill(null);
    setDue({ filters, sorts: next, fallback: loadedView });
  }

  function select(status: ListStatus) {
    if (status === active) return;
    leaving.current = false;
    setActive(status);
    // During a filter load, the address is written when the load settles, with this list.
    if (filtering) return;
    // The rows don't depend on the list (all three are loaded), so this needs no load and works offline.
    writeAddress(status, { filters, sorts });
  }

  /**
   * A write to one title. It is noted in shown.ts (startSave): a reload already under way then knows its read may be
   * older than this write, and a fresh render of Lists takes it (`showUnderWay` while it is under way, its outcome
   * once it answers). It counts in writesInFlight, so a reload waits for it before reading. It marks the title as
   * having a write on its way until it settles, then tells any "You might also like" row kept for Back, and Search, to
   * read again (library-changes, issue 191). `undoes`, for an Undo, is the outcome it undoes.
   *
   * The request never hangs for good: it has a hard time limit (src/lib/post-save). A save that got no answer at
   * all resolves as a failure (`unanswered`), as a dropped connection always has. When that took longer than the
   * screen waits for a save, the save may well have landed: the failure says it has no answer, not that it failed.
   * Whenever a save's fate is unknown (no answer, however soon, or the server's own fault), the lists are read again
   * to show what the server holds (settle.ts, issue 212). The rows stay marked stale until that read lands, so a read
   * that fails too is made again when the connection comes back or the screen next comes up.
   */
  async function write(
    ref: TitleId,
    save: TitleSave<ActionResult<ActionOutcome>>,
    showUnderWay?: (lists: Lists) => Lists,
    undoes?: ActionOutcome,
  ): Promise<WriteResult> {
    const noted = startSave(userId, ref, showUnderWay, undoes);
    const finishChange = startTitleChange(ref);
    let slow = false;
    const slowTimer = setTimeout(() => {
      slow = true;
    }, SAVE_LIMIT_MS);
    const pending = save.send();
    writesInFlight.add(pending);
    const answer = await pending;
    writesInFlight.delete(pending);
    clearTimeout(slowTimer);
    const { result, settled, catchUp } = settleSave(answer, {
      slow,
      words: undoes ? { failed: UNDO_FAILED, slow: NO_ANSWER_UNDO } : { failed: SAVE_UNANSWERED, slow: NO_ANSWER_SAVE },
    });
    finishSave(noted, settled);
    finishChange();
    if (catchUp) {
      markListsStale();
      void reload();
    }
    return result;
  }

  /** The open sheet, for an answer that comes late. */
  const sheetRef = useRef(sheet);
  useEffect(() => {
    sheetRef.current = sheet;
  });
  /** A late Save's error, for the sheet it came from while that one is still open. */
  const [sheetLate, setSheetLate] = useState<{ sheet: Sheet; error: string } | null>(null);
  /** The saves of the open sheet: made at its first Save, and replaced when another sheet opens (title-saves' ratingSheet). */
  const sheetSaves = useRef<{ sheet: Sheet; saves: SheetSaves<ActionResult<ActionOutcome>> } | null>(null);
  function savesOf(opened: Sheet, make: () => SheetSaves<ActionResult<ActionOutcome>>) {
    if (sheetSaves.current?.sheet !== opened) sheetSaves.current = { sheet: opened, saves: make() };
    return sheetSaves.current.saves;
  }
  /** Saves from the rating sheet whose answer it is still waiting for. */
  const sheetWaits = useRef(0);
  /** Counts changes to the open sheet's rating or review, so a save that lands late can tell whether any came after it. */
  const sheetEdits = useRef(0);

  /**
   * A save from the rating sheet. `handle` deals with its answer once, whenever it comes, and resolves to the
   * sheet's error, or null when the sheet should close. The sheet waits a limited time (issue 41): with no answer by
   * then it gets a message saying so, and its buttons come back with the rating and review still there. The save
   * carries on. If it then lands, the sheet closes, unless it is waiting on another save, whose answer it shows, or
   * its rating or review was changed since that Save: then it stays open, so nothing typed is dropped.
   * A late error shows in the sheet while it is still open, since the sheet covers the toast, and in the toast
   * otherwise. Save tapped again with nothing changed sends nothing new: it waits on the first save (bounded-saves).
   */
  async function saveFromSheet(
    ref: TitleId,
    save: TitleSave<ActionResult<ActionOutcome>>,
    handle: (result: ActionResult<ActionOutcome>) => string | null,
  ): Promise<string | null> {
    const opened = sheet;
    const edits = sheetEdits.current;
    sheetWaits.current++;
    setSheetLate(null);
    const waited = await bounded.run(
      `lists ${save.signature}`,
      async () => handle(await write(ref, save)),
      (late) => {
        if (late !== null) {
          // In the sheet it came from, unless that sheet is waiting on a newer Save, whose own answer it shows.
          if (sheetRef.current !== opened || opened === null) show(late);
          else if (sheetWaits.current === 0) setSheetLate({ sheet: opened, error: late });
        } else if (sheetWaits.current === 0 && sheetEdits.current === edits) setSheet((open) => (open === opened ? null : open));
      },
      save.key,
    );
    sheetWaits.current--;
    if (waited.timedOut) return NO_ANSWER_SAVE;
    if (waited.result === null) setSheet(null);
    return waited.result;
  }

  /**
   * Shows a saved row where its list's order puts it (placeTitle). When that order needs a value the row doesn't
   * carry (an IMDb sort, and a row read without IMDb ratings), the lists are read again instead of guessing a place.
   */
  function place(ref: TitleId, record: TitleRecord | null, actedOn: ActedOn) {
    if (placeTitle(ref, record, actedOn).unplaced) void reload();
  }

  /**
   * Undo for a move or an edit: restore the row in core, then show the row the Undo restored, where the one rule puts
   * it (placeTitle). For a move that is back where its time sorts it, as a reload shows it; for an edit, in place.
   * `keep` is the row its toast keeps clear of.
   *
   * On failure the screen still shows the save. A refusal undid nothing, so that matches the server, and the save
   * stands for the rows kept for Back too (finishSave). An Undo with no answer, or stopped by the server's own fault,
   * may have landed: the lists are read again (write), and the same Undo is offered again, as on the deck and the
   * title card (core's undoAfterFailedUndo, issue 212). If it had landed, core refuses the second try as a change
   * made since, and changes nothing.
   *
   * A toast that went up after the tap (a newer move or edit, with its own Undo) stays: the failure never takes down
   * a newer Undo (VISION invariant 2, failedUndoToast). The row still shows the save, so nothing is hidden.
   */
  function undoer(ref: TitleId, outcome: ActionOutcome, actedOn: ActedOn, keep?: string): () => Promise<void> {
    return async () => {
      setToast(null);
      const tappedAt = toastSeq.current;
      const result = await write(ref, listsUndo(ref, outcome), undefined, outcome);
      if (result.ok) return place(ref, result.value.current, actedOn);
      const failure: Toast = { id: ++toastSeq.current, message: result.error, keep };
      const again = undoAfterFailedUndo(failure, { unanswered: result.unanswered, retry: result.retry }, () => ++toastSeq.current);
      const next = again ? { ...again, undo: undoer(ref, outcome, actedOn, keep) } : failure;
      setToast((current) => failedUndoToast(current, tappedAt, next));
      if (result.stale) void reload();
    };
  }

  /**
   * A rating sheet's save refused because the title changed elsewhere (issues 79 and 103). The sheet stays open with
   * the message and what the user typed, so a review is still there to copy, and the lists reload behind it to show
   * where the title is now. The sheet keeps the row it opened with, or the one its own earlier Save left, so its next
   * Save is refused too, until the user cancels and opens it again on the row as it is now.
   */
  function refusedInSheet(result: { error: string }): string {
    void reload();
    return result.error;
  }

  async function saveMarkSeen(row: ListRow, rating: number, review: string): Promise<string | null> {
    const ref = toTitleId(row);
    const key = keyOf(row);
    const actedOn: ActedOn = { row, filters: loaded };
    if (!sheet) return "Couldn't save. Try again.";
    return saveFromSheet(ref, savesOf(sheet, () => listsSeenSheet(ref)).save(rating, review), (result) => {
      if (!result.ok) return result.stale ? refusedInSheet(result) : result.error;
      // The row below it, which the toast keeps clear of once this one leaves the Watchlist.
      const index = lists.watchlist.rows.findIndex((r) => keyOf(r) === key);
      const next = index >= 0 ? lists.watchlist.rows[index + 1] : undefined;
      place(ref, result.value.current, actedOn);
      const keep = next && keyOf(next);
      show("Moved to Seen", undoer(ref, result.value, actedOn, keep), keep);
      return null;
    });
  }

  async function saveEdit(row: ListRow, rating: number, review: string): Promise<string | null> {
    const ref = toTitleId(row);
    // `row` is the row the sheet opened with (fixed in `sheet`, not reread), so core saves the edit only while the
    // title still has that rating and review (issue 103). A Seen row always has a rating.
    if (row.rating === null) return "Couldn't save. Try again.";
    const shown = { rating: row.rating, review: row.review };
    const actedOn: ActedOn = { row, filters: loaded };
    if (!sheet) return "Couldn't save. Try again.";
    return saveFromSheet(ref, savesOf(sheet, () => editSheet(ref, shown)).save(rating, review), (result) => {
      if (!result.ok) return result.stale ? refusedInSheet(result) : result.error;
      place(ref, result.value.current, actedOn);
      show("Rating saved", undoer(ref, result.value, actedOn, keyOf(row)), keyOf(row));
      return null;
    });
  }

  async function addToWatchlist(row: ListRow) {
    const ref = toTitleId(row);
    const key = keyOf(row);
    const actedOn: ActedOn = { row, filters: loaded };
    // The row below it, which the toast keeps clear of once this one leaves Passed.
    const index = lists.passed.rows.findIndex((r) => keyOf(r) === key);
    const next = index >= 0 ? lists.passed.rows[index + 1] : undefined;
    // Moves on tap, with the row's buttons disabled until the move saves, on this screen and any brought up meanwhile
    // (write's startSave, issue 156). A failure puts the row back. A fresh render or a filter load that arrives before
    // the save answers shows the move too (write's `showUnderWay`, issues 137 and 168), but only when it shows the title
    // on Passed. One that doesn't read after the save, has filters the title doesn't fit, or holds the row only past
    // its first page: then the lists are read again behind it (catch-up.ts, issue 166).
    const move = (prev: Lists) => (prev.passed.rows.some((r) => keyOf(r) === key) ? showMoved(prev, row, "watchlist") : prev);
    updateLists(move);
    const result = await write(ref, listsWatchlist(ref), move);
    if (!result.ok) {
      // Back on Passed, where its own time sorts it: where it was.
      place(ref, rowAsRecord(row), actedOn);
      return failed(result);
    }
    // The saved row, wherever the rows show the title now: the rows can have started over meanwhile with the title
    // still on Passed. A fresh render or a filter load shows the move already (withSaves), but not one that holds the
    // row only past its first page (issue 166).
    place(ref, result.value.current, actedOn);
    const keep = next && keyOf(next);
    show("Moved to Watchlist", undoer(ref, result.value, actedOn, keep), keep);
  }

  async function showMore() {
    const status = active;
    const cursor = lists[status].nextCursor;
    if (!cursor || loadingMore || filtering) return;
    // A cursor belongs to the filters and the sort that made it. If the lists reload meanwhile, this page is dropped.
    const seq = loadSeq.current;
    const overlapped = watchWrites();
    setLoadingMore(true);
    const result = await call(() => loadMoreAction(status, cursor, filters, lists[status].sort), LOAD_FAILED);
    setLoadingMore(false);
    if (seq !== loadSeq.current || !mounted.current) return;
    if (!result.ok) return failed(result);
    if (addPage(status, result.value, overlapped())) void reload(1);
  }

  const current = lists[active];

  return (
    <Screen>
      <ScreenTitle>Lists</ScreenTitle>

      <div role="tablist" aria-label="Lists" className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-surface p-1">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            id={`list-tab-${t.status}`}
            aria-selected={active === t.status}
            aria-controls="list-panel"
            onClick={() => select(t.status)}
            className={`h-11 rounded-lg text-sm font-semibold ${
              active === t.status ? "bg-surface-raised text-foreground" : "text-muted"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* The deck's filters, applied to all three lists (VISION: "The filters that shape the deck also work on each list"),
          and the open list's sort beside them. */}
      <div className="flex items-start gap-2">
        <div data-slot="list-filters" className="min-w-0 flex-1">
          <FilterControl value={filters} onChange={applyFilters} hasServices={hasServices} busy={filtering || catchingUp} />
        </div>
        <SortControl list={active} value={sorts[active]} onChange={(sort) => applySort(active, sort)} busy={filtering || catchingUp} />
      </div>

      <section
        ref={panel}
        id="list-panel"
        role="tabpanel"
        aria-labelledby={`list-tab-${active}`}
        aria-busy={filtering || catchingUp}
        className={filtering ? "opacity-50 transition-opacity" : undefined}
      >
        {catchingUp ? (
          <CatchingUpRows />
        ) : current.rows.length === 0 ? (
          isDefaultFilterChoice(filters) ? (
            <div className="px-6 py-16 text-center">
              <p className="font-semibold">{EMPTY[active].title}</p>
              <p className="mt-1 text-sm text-muted">{EMPTY[active].note}</p>
            </div>
          ) : (
            <div className="px-6 py-16 text-center">
              <p className="font-semibold">Nothing here matches your filters</p>
              {filters.onMyServices && !hasServices ? (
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
                onClick={() => applyFilters({ ...DEFAULT_FILTER_CHOICE, genres: [] })}
                disabled={filtering}
                className="mt-4 h-11 rounded-full bg-surface-raised px-5 text-sm font-semibold"
              >
                Clear filters
              </button>
            </div>
          )
        ) : (
          <ul>
            {current.rows.map((row) => (
              <Row
                key={keyOf(row)}
                row={row}
                showImdb={current.sort.startsWith("imdb_")}
                busy={pending.has(keyOf(row))}
                onMarkSeen={() => setSheet({ mode: "markSeen", row })}
                onEdit={() => setSheet({ mode: "edit", row })}
                onAddToWatchlist={() => addToWatchlist(row)}
              />
            ))}
          </ul>
        )}

        {!catchingUp && current.nextCursor && (
          <button
            type="button"
            onClick={showMore}
            disabled={loadingMore || refill !== null}
            className="mt-4 h-11 w-full rounded-xl bg-surface font-medium disabled:text-muted"
          >
            {loadingMore || refill !== null ? "Loading…" : "Show more"}
          </button>
        )}
      </section>

      {/* Room to scroll the last row above the Undo toast: the toast and its gap over the tab bar, less the screen's own bottom padding. */}
      <div aria-hidden="true" data-slot="toast-room" className="h-14" />

      {toast && (
        <div
          ref={toastEl}
          role="status"
          className="fixed right-[var(--screen-pad-right)] left-[var(--screen-pad-left)] z-40 flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-surface-raised py-1 pr-1 pl-4 shadow-lg shadow-black/40"
          style={{ bottom: "calc(var(--tab-bar-height) + env(safe-area-inset-bottom) + 0.75rem)" }}
        >
          <span className="text-sm">{toast.message}</span>
          {toast.undo && (
            <button type="button" onClick={toast.undo} className="h-11 shrink-0 px-3 font-semibold text-accent">
              Undo
            </button>
          )}
        </div>
      )}

      {sheet && (
        <RatingSheet
          key={`${sheet.mode}:${keyOf(sheet.row)}`}
          heading={sheet.mode === "markSeen" ? "Mark as seen" : "Edit rating"}
          title={displayTitle(sheet.row)}
          subtitle={subtitleOf(sheet.row)}
          posterUrl={sheet.row.posterUrl}
          initialRating={sheet.mode === "edit" ? sheet.row.rating : null}
          initialReview={sheet.mode === "edit" ? sheet.row.review : null}
          onCancel={() => setSheet(null)}
          onSave={(rating, review) =>
            sheet.mode === "markSeen" ? saveMarkSeen(sheet.row, rating, review) : saveEdit(sheet.row, rating, review)
          }
          onEdit={() => sheetEdits.current++}
          lateError={sheetLate?.sheet === sheet ? sheetLate.error : null}
          note={<ReviewNote />}
        />
      )}
    </Screen>
  );
}

/** Rows standing in while the lists are read again after a change of the user's own (issue 294). */
function CatchingUpRows() {
  return (
    <ul aria-label="Loading" className="motion-safe:animate-pulse">
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="flex items-center gap-3 border-b border-hairline py-3 last:border-b-0">
          <div className="h-21 w-14 shrink-0 rounded-md bg-surface" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-4 w-2/3 rounded bg-surface" />
            <div className="h-3 w-1/3 rounded bg-surface" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Row({
  row,
  showImdb,
  busy,
  onMarkSeen,
  onEdit,
  onAddToWatchlist,
}: {
  row: ListRow;
  /** The list is sorted by IMDb rating: the row shows its rating, so the order explains itself. */
  showImdb: boolean;
  /** A save for the row's title is under way: its button waits. */
  busy: boolean;
  onMarkSeen: () => void;
  onEdit: () => void;
  onAddToWatchlist: () => void;
}) {
  const title = displayTitle(row);
  return (
    <ListRowView row={row} showImdb={showImdb}>
      {row.status === "watchlist" && (
        <RowButton label="Seen it" aria={`Mark ${title} as seen`} onClick={onMarkSeen} disabled={busy} />
      )}
      {row.status === "passed" && (
        <RowButton label="+ Watchlist" aria={`Move ${title} to Watchlist`} onClick={onAddToWatchlist} disabled={busy} />
      )}
      {row.status === "seen" && <RowButton label="Edit" aria={`Edit rating for ${title}`} onClick={onEdit} disabled={busy} />}
    </ListRowView>
  );
}

function RowButton({
  label,
  aria,
  onClick,
  disabled,
}: {
  label: string;
  aria: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={aria}
      onClick={onClick}
      disabled={disabled}
      className="h-11 shrink-0 rounded-full bg-surface-raised px-4 text-sm font-semibold disabled:text-muted"
    >
      {label}
    </button>
  );
}
