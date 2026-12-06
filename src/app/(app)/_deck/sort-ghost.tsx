"use client";

import { useEffect } from "react";
import { ratingText } from "../_components/stars";
import { SortIcon } from "./deck-buttons";
import type { Ghost } from "./sort-motion";

/** Longer than any ghost's motion (globals.css, `.sort-ghost`): a ghost whose animationend never comes still goes. */
const FALLBACK_MS = 1000;

/**
 * The posters leaving the stage after a sort (sort-motion.ts), each with the mark of the button that sent it, over the
 * next card's poster. Drawn over the stage's top, where the next card's poster sits once the deck scrolls it to the
 * top, and clipped at the screen's sides, so a poster leaving sideways never makes the page scroll. Never takes a tap
 * and is hidden from screen readers: the Undo toast says what happened.
 */
export function SortGhosts({ ghosts, onDone }: { ghosts: Ghost[]; onDone: (id: number) => void }) {
  if (ghosts.length === 0) return null;
  return (
    <div data-slot="sort-ghosts" aria-hidden className="sort-ghosts">
      {ghosts.map((g) => (
        <SortGhost key={g.id} ghost={g} onDone={onDone} />
      ))}
    </div>
  );
}

function SortGhost({ ghost, onDone }: { ghost: Ghost; onDone: (id: number) => void }) {
  const { id, kind } = ghost;
  useEffect(() => {
    const t = setTimeout(() => onDone(id), FALLBACK_MS);
    return () => clearTimeout(t);
  }, [id, onDone]);
  return (
    <div
      className="sort-ghost"
      data-kind={kind}
      // Only its own motion ends it, not its mark's.
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) onDone(id);
      }}
    >
      {ghost.posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- the same TMDB poster the card showed, already loaded
        <img src={ghost.posterUrl} alt="" decoding="sync" className="h-full w-full rounded-2xl bg-surface object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-2xl bg-surface p-6 text-center text-xl font-semibold text-muted">
          {ghost.title}
        </div>
      )}
      <span className="sort-ghost-tint" />
      {kind === "watchlist" && <span className="sort-ghost-burst" />}
      <span className="sort-ghost-mark">
        <SortIcon kind={kind} size={kind === "seen" && ghost.rating !== null ? 26 : 40} strokeWidth={2.5} />
        {kind === "seen" && ghost.rating !== null && <span className="tabular-nums">{ratingText(ghost.rating)}</span>}
      </span>
    </div>
  );
}
