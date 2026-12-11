"use client";

import { useState } from "react";
import { DEFAULT_LIST_SORT, type ListSort } from "@/core/library/types";
import { describeListSort, SORT_OPTIONS, sortOptionsFor, type SortBy } from "@/core/lists/sort";
import type { ListStatus } from "@/core/types";

export interface SortControlProps {
  /** The list on screen. Its options (My rating is Seen's alone) and its sort. */
  list: ListStatus;
  /** The list's applied sort. */
  value: ListSort;
  /** Called once, when the sheet closes with a changed sort. */
  onChange: (next: ListSort) => void;
  /** Dims the button while the new order loads. */
  busy?: boolean;
  /**
   * The words for the rating sort when the list is someone else's ("Their rating"): the order is by the rating the
   * rows show, which is the list owner's. Left out, it reads "My rating".
   */
  ratingLabel?: string;
}

const LIST_NAMES: Record<ListStatus, string> = { watchlist: "Watchlist", seen: "Seen", passed: "Passed" };

/** Under the sorts that read metadata, a title without the value stays in the list, last in either order. */
const LAST_NOTE: Partial<Record<SortBy, string>> = {
  imdb: "Titles IMDb hasn't rated come last.",
  year: "Titles with no release year come last.",
  title: "Titles whose details can't be loaded come last.",
};

const labelFor = (by: SortBy, ratingLabel?: string) => (by === "mine" && ratingLabel ? ratingLabel : SORT_OPTIONS[by].label);

/** The words for a sort: its option and its direction. A sort the Lists tab doesn't offer reads as the default. */
function wordsFor(sort: ListSort, ratingLabel?: string) {
  const d = describeListSort(sort) ?? describeListSort(DEFAULT_LIST_SORT)!;
  const option = SORT_OPTIONS[d.by];
  return { by: d.by, reversed: d.reversed, label: labelFor(d.by, ratingLabel), direction: d.reversed ? option.reverseLabel : option.firstLabel };
}

/**
 * The open list's sort, beside the Filters button: a button that shows the applied order, and a full-screen sheet to
 * change it, drawn like the filter sheet. The sheet edits a draft and applies it once, on Done, so the list reloads
 * once per change. Core sorts the whole list; this only picks the order.
 */
export function SortControl({ list, value, onChange, busy = false, ratingLabel }: SortControlProps) {
  const [draft, setDraft] = useState<ListSort | null>(null);
  const applied = wordsFor(value, ratingLabel);
  const changed = value !== DEFAULT_LIST_SORT;

  function close(next: ListSort) {
    setDraft(null);
    if (next !== value) onChange(next);
  }

  return (
    <div data-slot="sort" className="mb-3 flex shrink-0 items-center">
      <button
        type="button"
        onClick={() => setDraft(value)}
        aria-haspopup="dialog"
        aria-label={`Sort ${LIST_NAMES[list]}: ${applied.label}, ${applied.direction.toLowerCase()}`}
        className={`flex h-11 max-w-44 items-center gap-1.5 rounded-full px-4 text-sm font-semibold ${
          changed ? "bg-accent text-black" : "bg-surface-raised"
        } ${busy ? "opacity-60" : ""}`}
      >
        <SortIcon reversed={applied.reversed} />
        <span className="truncate">{applied.label}</span>
      </button>

      {draft && <SortSheet list={list} draft={draft} setDraft={setDraft} onDone={close} ratingLabel={ratingLabel} />}
    </div>
  );
}

function SortSheet({
  list,
  draft,
  setDraft,
  onDone,
  ratingLabel,
}: {
  list: ListStatus;
  draft: ListSort;
  setDraft: (s: ListSort) => void;
  onDone: (s: ListSort) => void;
  ratingLabel?: string;
}) {
  const current = wordsFor(draft);
  const pick = (by: SortBy) => setDraft(SORT_OPTIONS[by].first);
  const option = SORT_OPTIONS[current.by];

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="sort-sheet-heading" className="sheet-in fixed inset-0 z-50 flex flex-col bg-background">
      <header className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-hairline pt-[env(safe-area-inset-top)] pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))]">
        <button
          type="button"
          onClick={() => setDraft(DEFAULT_LIST_SORT)}
          disabled={draft === DEFAULT_LIST_SORT}
          className="h-14 justify-self-start px-3 text-accent disabled:text-muted"
        >
          Reset
        </button>
        <h2 id="sort-sheet-heading" className="text-base font-semibold">
          Sort {LIST_NAMES[list]}
        </h2>
        <button type="button" onClick={() => onDone(draft)} className="h-14 justify-self-end px-3 font-semibold text-accent">
          Done
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)] pt-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
        <section className="mb-7">
          <h3 className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">Sort by</h3>
          <div role="radiogroup" aria-label="Sort by" className="overflow-hidden rounded-2xl bg-surface">
            {sortOptionsFor(list).map((by) => {
              const on = current.by === by;
              return (
                <button
                  key={by}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => pick(by)}
                  className="flex min-h-13 w-full items-center justify-between gap-3 border-b border-hairline px-4 text-left last:border-b-0"
                >
                  <span className="font-medium">{labelFor(by, ratingLabel)}</span>
                  {on && <CheckIcon />}
                </button>
              );
            })}
          </div>
        </section>

        <section className="mb-7">
          <h3 className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">Order</h3>
          <div role="radiogroup" aria-label="Order" className="grid grid-cols-2 gap-1 rounded-xl bg-surface p-1">
            {[
              { sort: option.first, label: option.firstLabel },
              { sort: option.reverse, label: option.reverseLabel },
            ].map((o) => (
              <button
                key={o.sort}
                type="button"
                role="radio"
                aria-checked={draft === o.sort}
                onClick={() => setDraft(o.sort)}
                className={`h-11 rounded-lg text-sm font-semibold ${draft === o.sort ? "bg-surface-raised text-foreground" : "text-muted"}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          {LAST_NOTE[current.by] && <p className="mt-2 px-1 text-sm text-muted">{LAST_NOTE[current.by]}</p>}
        </section>
      </div>
    </div>
  );
}

/** The order's arrow: down for the option's first direction (highest, newest, A to Z first), up for its reverse. */
function SortIcon({ reversed }: { reversed: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {reversed ? <path d="M8 13V3M4 7l4-4 4 4" /> : <path d="M8 3v10M4 9l4 4 4-4" />}
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-accent">
      <path d="M4 9.5l3.2 3L14 5.5" />
    </svg>
  );
}
