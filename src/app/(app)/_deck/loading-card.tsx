"use client";

import { useEffect, useId, useState } from "react";
import type { DiscoveryMode } from "@/core/types";
import { CardBack } from "../_components/card-back";
import { claimEarlyDeckStart } from "./early-page";

/**
 * How long the deck has been waiting decides what the loading card says (DESIGN-PRINCIPLES.md, response time).
 * Quiet first, so a fast load never flashes anything but an empty slot. Past about a second the card backs start
 * moving and a caption says it is working, fading in slowly from nothing, so a load that ends just after the second
 * shows next to nothing. Past several seconds the caption says, in plain words, that this one is taking longer.
 * WORKING_AFTER_MS is also the CSS delay of `.loading-delayed` in globals.css: keep the two the same.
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
 * The loading card: card backs in motion over a small caption, in the poster's place, so nothing moves when the card
 * arrives (Alex's approved prototype). Discover riffles three backs; For you deals a hand of three into a fan. Mounted
 * only while the deck waits (first load, a mode or filter change, a refill, a retry), so a wait that follows a card, an
 * error or an end state starts quiet. A mode or filter change made while it already waits keeps its phase.
 *
 * The motion and the caption are in the markup from the start, held back by a CSS delay of one second. So on a full
 * load they show a second after the server's HTML is painted, even while the app's JavaScript is still loading or
 * hydrating. The long wait's words and what a screen reader hears follow `phase`, which is timed from the same moment:
 * the inline early request's start on a full load's first wait (claimEarlyDeckStart), the mount for any other. The
 * animated elements stay the same from quiet to long, so the loop never restarts; only the caption's words change.
 * The server render and the first client render are both quiet, so hydration matches. Under reduced motion it waits
 * the second, then shows a still stack and the words.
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
  // The same on the server and the client. Only letters, digits and dashes, so it is safe inside `url(#...)`.
  const ids = `loading-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const caption = loadingWords(phase === "long" ? "long" : "working", mode)!;
  const words = loadingWords(phase, mode);

  return (
    // Out to the screen's edges, and clipped there sideways: the riffle's front card swings past the poster's box, and
    // on a phone narrower than 390 px a little past the screen, which would otherwise let the page scroll sideways.
    <div
      data-slot="loading-card"
      data-phase={phase}
      className="-mr-[var(--screen-pad-right)] -ml-[var(--screen-pad-left)] overflow-x-clip pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)]"
    >
      <div className="relative mx-auto aspect-[2/3] h-[min(52svh,calc((var(--app-width)-2rem)*1.5))]">
        <div aria-hidden className="loading-delayed absolute inset-0 grid place-items-center">
          <div className={`loading-stage ${mode === "for_you" ? "loading-deal" : "loading-riffle"}`}>
            {[0, 1, 2].map((i) => (
              <CardBack key={i} id={`${ids}-${i}`} className="loading-back" />
            ))}
            <div className="loading-caption">
              <div className="loading-caption-title">
                {caption.title}
                <span className="loading-dots">
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </div>
              {caption.note && <div className="loading-caption-note loading-words">{caption.note}</div>}
            </div>
          </div>
        </div>
        {/* Always in the tree, so a screen reader hears each change of phase. */}
        <p role="status" className="sr-only">
          {words ? `${words.title}…${words.note ? ` ${words.note}` : ""}` : "Loading"}
        </p>
      </div>
    </div>
  );
}
