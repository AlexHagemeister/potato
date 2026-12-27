"use client";

import { useEffect, useState } from "react";

// The Undo toast and the error notice, shared by the deck and the full title card.
// Presentational only: each screen owns the state, the timer, and where the pills sit.
//
// Where they sit (issue 50): never over the bottom of the card. The card's IMDb
// rating sits just above the fold (VISION invariant 5), so anything laid over
// the bottom of the scroll area, or any strip that shrinks it, hides the rating.
// The title card puts them in its top row. The deck's top row is full (the mode
// picker and Filters stay there, issue 61), so its Undo sits over the top of
// the poster.

// No vertical padding: each button fills the pill's full 44 px height, so its tap target meets the 44 pt minimum
// (issue 68) and the pill still fits a 44 px top row without moving anything.
const PILL = "flex min-h-11 min-w-0 items-center gap-2 bg-surface-raised pr-1 pl-4 ring-1 ring-hairline";

/**
 * The message, put in again just after its pill comes up. A screen reader may say nothing for a live region that
 * enters the page with its text already in it, so the text is hidden from it at first and then arrives as an addition
 * to a region it knows (issue 61). Nothing changes on screen.
 */
function Announced({ message }: { message: string }) {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setUp(true), 100);
    return () => clearTimeout(timer);
  }, []);
  return (
    <span key={up ? "said" : "waiting"} aria-hidden={!up || undefined}>
      {message}
    </span>
  );
}

/**
 * The confirmation of a sort, with its Undo. The message wraps to two lines when the space is narrow, and the
 * button's sides are tighter under 360 px, so a long message keeps more of its width (issue 61).
 * `whole` lets a long message (one that names a long title) take the lines it needs, where the pill has room to grow.
 * Its corners stay those of a one-line pill, so a tall one never cuts into the text.
 * `onDismiss` adds a cross, for an Undo that stays up until it is tapped.
 */
export function UndoPill({
  message,
  onUndo,
  onDismiss,
  whole = false,
}: {
  message: string;
  onUndo: () => void;
  onDismiss?: () => void;
  whole?: boolean;
}) {
  return (
    <div role="status" data-toast="undo" className={`${PILL} ${whole ? "rounded-[22px]" : "rounded-full"}`}>
      <span className={`min-w-0 text-sm leading-tight ${whole ? "py-1" : "line-clamp-2"}`}>
        <Announced message={message} />
      </span>
      <button type="button" onClick={onUndo} className="h-11 shrink-0 rounded-full px-4 text-sm font-semibold text-accent max-[359px]:px-3">
        Undo
      </button>
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss undo"
          onClick={onDismiss}
          className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted"
        >
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** An error message. It shows beside the Undo, never in place of it, and stays until dismissed. */
export function NoticePill({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div role="status" data-toast="notice" className={`${PILL} rounded-full`}>
      {/* Unclamped (a notice can name a long title), so the text keeps its own padding when it wraps past 44 px. */}
      <span className="min-w-0 py-1 text-sm leading-tight">
        <Announced message={message} />
      </span>
      <button type="button" aria-label="Dismiss" onClick={onDismiss} className="h-11 shrink-0 rounded-full px-3 text-sm text-muted">
        OK
      </button>
    </div>
  );
}
