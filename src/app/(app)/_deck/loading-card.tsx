"use client";

import { useEffect, useState } from "react";
import type { DiscoveryMode } from "@/core/types";
import { claimEarlyDeckStart } from "./early-page";

/**
 * How long the deck has been waiting decides what the loading card says (DESIGN-PRINCIPLES.md, response time).
 * Quiet first, so a fast load never flashes words: just the card's shape. Past about a second it says it is working,
 * fading in slowly from nothing, so a load that ends just after the second shows next to nothing. Past several seconds
 * it says, in plain words, that this one is taking longer. WORKING_AFTER_MS is also the CSS delay of `.loading-delayed`
 * in globals.css: keep the two the same.
 */
export const WORKING_AFTER_MS = 1000;
export const LONG_AFTER_MS = 8000;

export type LoadingPhase = "quiet" | "working" | "long";

/** The words for each phase. For you names itself: its first deal is the slow one. */
export function loadingWords(phase: LoadingPhase, mode: DiscoveryMode): { title: string; note: string | null } | null {
  if (phase === "quiet") return null;
  if (phase === "long") return { title: "Still dealing", note: "This deck is taking a moment." };
  return { title: mode === "for_you" ? "Dealing picks for you" : "Shuffling the deck", note: null };
}

/**
 * The loading card, in the card's shape so nothing moves when the card arrives. Mounted only while the deck waits
 * (first load, a mode or filter change, a refill, a retry), so a wait that follows a card, an error or an end state
 * starts quiet. A mode or filter change made while it already waits keeps its phase.
 *
 * The working words and the sheen are in the markup from the start, held back by a CSS delay of one second. So on a
 * full load they show a second after the server's HTML is painted, even while the app's JavaScript is still loading
 * or hydrating (PR 316 review: on a phone's first open after a deploy that can take seconds). The long message and
 * what a screen reader hears follow `phase`, which is timed from the same moment: the inline early request's start on
 * a full load's first wait (claimEarlyDeckStart), the mount for any other. The server render and the first client
 * render are both quiet, so hydration matches. Under reduced motion the words appear without a fade and the sheen is off.
 */
export function LoadingCard({ mode }: { mode: DiscoveryMode }) {
  const [phase, setPhase] = useState<LoadingPhase>("quiet");
  useEffect(() => {
    const start = claimEarlyDeckStart();
    const elapsed = start === null ? 0 : Math.max(0, performance.now() - start);
    const working = setTimeout(() => setPhase((p) => (p === "quiet" ? "working" : p)), Math.max(0, WORKING_AFTER_MS - elapsed));
    const long = setTimeout(() => setPhase("long"), Math.max(0, LONG_AFTER_MS - elapsed));
    return () => {
      clearTimeout(working);
      clearTimeout(long);
    };
  }, []);
  const working = loadingWords("working", mode)!;
  const words = loadingWords(phase, mode);

  return (
    <div data-slot="loading-card" data-phase={phase}>
      <div className="relative mx-auto aspect-[2/3] h-[min(52svh,calc((100vw-2rem)*1.5))] overflow-hidden rounded-2xl bg-surface">
        <div aria-hidden className="loading-delayed absolute inset-0">
          <div className="loading-sheen absolute inset-0" />
        </div>
        <div aria-hidden className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          {phase === "long" && words ? (
            <div className="loading-words">
              <p className="text-lg font-semibold">{words.title}&hellip;</p>
              {words.note && <p className="mt-2 text-sm text-muted">{words.note}</p>}
            </div>
          ) : (
            // Not keyed by phase: it stays the same element from quiet to working, so its CSS delay runs once.
            <p className="loading-delayed text-lg font-semibold">{working.title}&hellip;</p>
          )}
        </div>
        {/* Always in the tree, so a screen reader hears each change of phase. */}
        <p role="status" className="sr-only">
          {words ? `${words.title}…${words.note ? ` ${words.note}` : ""}` : "Loading"}
        </p>
      </div>
      <div className="mt-5 h-7 w-3/4 rounded-lg bg-surface" />
      <div className="mt-2 h-5 w-1/3 rounded-lg bg-surface" />
      <div className="mt-4 h-8 w-1/2 rounded-lg bg-surface" />
    </div>
  );
}
