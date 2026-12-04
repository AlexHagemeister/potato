"use client";

import { useEffect, useState } from "react";
import type { DiscoveryMode } from "@/core/types";

/**
 * How long the deck has been waiting decides what the loading card says (DESIGN-PRINCIPLES.md, response time).
 * Quiet first, so a fast load never flashes words: just the card's shape. Past about a second it says it is working,
 * fading in slowly from nothing (globals.css), so a load that ends just after the second shows next to nothing.
 * Past several seconds it says, in plain words, that this one is taking longer.
 */
export const WORKING_AFTER_MS = 1000;
export const LONG_AFTER_MS = 8000;

export type LoadingPhase = "quiet" | "working" | "long";

/** The words for each phase. For you names itself: its first deal is the slow one. */
export function loadingWords(phase: LoadingPhase, mode: DiscoveryMode): { title: string; note: string | null } | null {
  if (phase === "quiet") return null;
  if (phase === "long") return { title: "Still digging", note: "This deck is taking longer than usual. Hang tight." };
  return { title: mode === "for_you" ? "Digging up picks for you" : "Digging up titles", note: null };
}

/**
 * The loading card, in the card's shape so nothing moves when the card arrives. Mounted only while the deck waits
 * (first load, a mode or filter change, a refill, a retry), so a wait that follows a card, an error or an end state
 * starts quiet. A mode or filter change made while it already waits keeps its phase. The server render and the
 * first client render are both quiet, so hydration matches. Under reduced motion the sheen is off and the words alone
 * carry the status.
 */
export function LoadingCard({ mode }: { mode: DiscoveryMode }) {
  const [phase, setPhase] = useState<LoadingPhase>("quiet");
  useEffect(() => {
    const working = setTimeout(() => setPhase("working"), WORKING_AFTER_MS);
    const long = setTimeout(() => setPhase("long"), LONG_AFTER_MS);
    return () => {
      clearTimeout(working);
      clearTimeout(long);
    };
  }, []);
  const words = loadingWords(phase, mode);

  return (
    <div data-slot="loading-card" data-phase={phase}>
      <div className="relative mx-auto aspect-[2/3] h-[min(52svh,calc((100vw-2rem)*1.5))] overflow-hidden rounded-2xl bg-surface">
        {words && (
          <div aria-hidden className="loading-words absolute inset-0">
            <div className="loading-sheen absolute inset-0" />
          </div>
        )}
        {/* Always in the tree, so a screen reader hears each change of phase. */}
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          {words ? (
            <div key={phase} className="loading-words">
              <p className="text-lg font-semibold">{words.title}&hellip;</p>
              {words.note && <p className="mt-2 text-sm text-muted">{words.note}</p>}
            </div>
          ) : (
            <span className="sr-only">Loading</span>
          )}
        </div>
      </div>
      <div className="mt-5 h-7 w-3/4 rounded-lg bg-surface" />
      <div className="mt-2 h-5 w-1/3 rounded-lg bg-surface" />
      <div className="mt-4 h-8 w-1/2 rounded-lg bg-surface" />
    </div>
  );
}
