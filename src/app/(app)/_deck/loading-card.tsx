"use client";

import { useEffect, useId, useState } from "react";
import type { DiscoveryMode } from "@/core/types";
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

// The reel's window and sprocket holes, from the approved prototype.
const WINDOWS: [number, number][] = [
  [50.0, 25.0],
  [69.97, 39.51],
  [62.34, 62.99],
  [37.66, 62.99],
  [30.03, 39.51],
];
const SPROCKETS: [number, number][] = [
  [50.0, 39.0],
  [56.06, 42.5],
  [56.06, 49.5],
  [50.0, 53.0],
  [43.94, 49.5],
  [43.94, 42.5],
];
const COIL_RINGS = [14, 16.5, 19, 21.5, 24, 26.5, 29, 31.5];
const STRIP = "M 46 76 L 68 76 C 90 76 100 83 98 97 C 96 109 80 111 84 121";

/**
 * The gold film reel on a card back: a film coil shows through its five windows, and the strip leaves the coil and
 * slides out from under the rim. Its gradient and mask ids carry `id`, so the three backs on screen don't collide.
 */
function ReelMark({ id }: { id: string }) {
  const gold = `${id}-gold`;
  const coil = `${id}-coil`;
  const reel = `${id}-reel`;
  return (
    <svg viewBox="0 0 110 125" aria-hidden="true">
      <defs>
        <linearGradient id={gold} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0" stopColor="#f8dc92" />
          <stop offset="0.5" stopColor="#e2b250" />
          <stop offset="1" stopColor="#a77826" />
        </linearGradient>
        <radialGradient id={coil} cx="50%" cy="45%" r="55%">
          <stop offset="0" stopColor="#5a3f17" />
          <stop offset="1" stopColor="#3a280e" />
        </radialGradient>
        <mask id={reel}>
          <rect width="110" height="125" fill="#fff" />
          {WINDOWS.map(([cx, cy]) => (
            <circle key={`w${cx},${cy}`} cx={cx} cy={cy} r="10.5" fill="#000" />
          ))}
          {SPROCKETS.map(([cx, cy]) => (
            <circle key={`s${cx},${cy}`} cx={cx} cy={cy} r="1.5" fill="#000" />
          ))}
          <circle cx="50" cy="46" r="2.6" fill="#000" />
        </mask>
      </defs>
      <circle cx="50" cy="46" r="34" fill={`url(#${coil})`} />
      {COIL_RINGS.map((r) => (
        <circle key={r} cx="50" cy="46" r={r} fill="none" stroke="#d6a14a" strokeOpacity="0.18" strokeWidth="0.6" />
      ))}
      <g fill="none" strokeLinecap="butt" strokeLinejoin="round">
        <path d={STRIP} stroke="#6a4a1c" strokeWidth="12" />
        <path d={STRIP} stroke="#141417" strokeWidth="9.4" strokeDasharray="1.6 2.4" />
        <path d={STRIP} stroke="#7a5622" strokeWidth="5.6" />
        <path d={STRIP} stroke="#d6a14a" strokeOpacity="0.25" strokeWidth="5.6" strokeDasharray="7 1.2" />
      </g>
      <circle cx="50" cy="46" r="38" fill={`url(#${gold})`} mask={`url(#${reel})`} />
      <circle cx="50" cy="46" r="35.5" fill="none" stroke="#6e4f18" strokeOpacity="0.45" strokeWidth="1.2" />
      <circle cx="50" cy="46" r="12" fill="none" stroke="#6e4f18" strokeOpacity="0.4" strokeWidth="1" />
    </svg>
  );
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
      <div className="relative mx-auto aspect-[2/3] h-[min(52svh,calc((100vw-2rem)*1.5))]">
        <div aria-hidden className="loading-delayed absolute inset-0 grid place-items-center">
          <div className={`loading-stage ${mode === "for_you" ? "loading-deal" : "loading-riffle"}`}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="loading-back">
                <ReelMark id={`${ids}-${i}`} />
              </div>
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
