"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CardBack } from "../_components/card-back";
import { ChoiceIcon, choiceTone } from "./choice-icon";
import { CHOICES, choiceLine, DEALT_TITLES, type ChoiceKind } from "./copy";
import { DrawnPoster } from "./posters";

/**
 * The landing's hero, from the prototype Alex approved: a deck that deals itself. Three card backs (the loading
 * card's, _components/card-back.tsx) sit stacked. The top card turns over to a poster, one of the four buttons under
 * the deck lights up in gold, a line under the buttons says what that button does, and the card leaves the way the
 * button sends it: Watchlist right, Pass left, Skip down, Seen it up. Then the next card comes up and turns over.
 *
 * The server HTML is the loop's first still frame: Saltlight face up with Watchlist lit and its line. So the page
 * reads the same before the JavaScript loads, and the first client render matches it. The loop starts only in an
 * effect, and only while the tab is visible, the deck is on screen, and the reader has not asked for reduced motion.
 * Under reduced motion CSS shows the same deck with no button lit and, in place of the one line, a line for each of
 * the four buttons (that list is also what a screen reader reads, always; the moving picture is hidden from it).
 *
 * Only transform and opacity move. A card's 3D turn would flatten if the card itself faded, so a leaving or arriving
 * card fades its two faces instead (globals.css, `.landing-face`). The page's scroller clips sideways, so a card
 * leaving left or right never lets the page scroll.
 */

/** The order the deck deals its verdicts in, so all four buttons show. Title `i` is DEALT_TITLES[i % 3]. */
const VERDICTS: readonly ChoiceKind[] = ["watchlist", "pass", "skip", "seen"];

type Phase = "flip" | "lit" | "leave" | "rest";

/** How long each step holds, in ms. The first frame (the server's) holds a little longer, so it reads before it moves. */
const HOLD: Record<Phase, number> = { flip: 1500, lit: 900, leave: 900, rest: 450 };
const FIRST_HOLD = 2200;

/** Resting places in the stack, front to back: x and y in percent of the card, and a tilt. */
const REST: readonly [number, number, number][] = [
  [0, 0, 0],
  [5, -2.5, 3],
  [9, -5, 6],
];

/** Where a card goes when its button sends it, and how small it gets on the way. */
const EXIT: Record<ChoiceKind, [number, number, number, number]> = {
  pass: [-170, 6, -18, 1],
  skip: [0, 120, 0, 0.9],
  watchlist: [170, -6, 16, 1],
  seen: [0, -150, -4, 1],
};

// Every state writes the same four functions, so the browser interpolates each one rather than a matrix.
function place(x: number, y: number, tilt: number, scale: number, faceUp: boolean): string {
  return `translate(${x}%, ${y}%) rotate(${tilt}deg) scale(${scale}) rotateY(${faceUp ? 180 : 0}deg)`;
}

const verdictOf = (i: number) => VERDICTS[i % VERDICTS.length];
const choiceOf = (kind: ChoiceKind) => CHOICES.find((c) => c.kind === kind)!;

function DealtCard({
  index,
  id,
  transform,
  up,
  out,
  exit,
  arriving,
}: {
  index: number;
  id: string;
  transform: string;
  up: boolean;
  out: boolean;
  exit?: ChoiceKind;
  arriving: boolean;
}) {
  // A card dealt onto the bottom of the stack starts a little lower with its faces clear, then settles in on the next
  // frame, so it rises into place. Only the loop deals one; the server's three start in place.
  const [settled, setSettled] = useState(!arriving);
  useEffect(() => {
    if (settled) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setSettled(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [settled]);

  const title = DEALT_TITLES[index % DEALT_TITLES.length];
  const [x, y, tilt] = REST[2];
  return (
    <div
      className="landing-card"
      data-up={up && settled ? "" : undefined}
      data-clear={out || !settled ? "" : undefined}
      data-exit={out ? exit : undefined}
      style={{ transform: settled ? transform : place(x, y + 12, tilt, 1, false) }}
    >
      <CardBack id={id} className="landing-face landing-back" />
      <div className="landing-face landing-front @container">
        <DrawnPoster art={title.art} className="absolute inset-0 block size-full" />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-b from-transparent to-[rgb(8_8_9/0.92)] to-55% px-3 pt-11 pb-3 @max-[90px]:hidden">
          <p className="text-[length:min(1.0625rem,9cqw)] leading-tight font-semibold tracking-tight">{title.title}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[length:min(0.75rem,6.5cqw)] whitespace-nowrap text-[#b3b3b8]">
            {title.meta}
            {/* Where a real card shows the IMDb rating, but a plain star: the score is invented. */}
            <span className="inline-flex items-center gap-1 font-semibold text-foreground">
              <svg viewBox="0 0 24 24" className="size-2.5 text-accent">
                <path d="M12 1l3.1 7.3 7.9.7-6 5.2 1.8 7.8L12 17.8 5.2 22l1.8-7.8-6-5.2 7.9-.7z" fill="currentColor" />
              </svg>
              {title.rating}
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}

export function DealtDeck() {
  // `n` is the card on top: card `i` is title i % 3 with verdict VERDICTS[i % 4]. The first state is the server's frame.
  const [{ n, phase }, setStep] = useState<{ n: number; phase: Phase }>({ n: 0, phase: "lit" });
  const [active, setActive] = useState(false);
  const table = useRef<HTMLDivElement>(null);
  // The same on the server and the client. Only letters, digits and dashes, so it is safe inside `url(#...)`.
  const ids = `landing-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  // Run only while it can be seen: the tab is visible, the deck is on screen, and motion is welcome.
  useEffect(() => {
    const node = table.current;
    if (!node) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let onScreen = false;
    const update = () => {
      // Reduced motion turned on mid-loop goes back to the still frame, not whatever frame was showing.
      if (reduce.matches) setStep({ n: 0, phase: "lit" });
      setActive(onScreen && document.visibilityState === "visible" && !reduce.matches);
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      update();
    });
    observer.observe(node);
    document.addEventListener("visibilitychange", update);
    reduce.addEventListener("change", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduce.removeEventListener("change", update);
    };
  }, []);

  // One timer at a time. A pause drops it; on resume the step holds its full time again.
  useEffect(() => {
    if (!active) return;
    const hold = n === 0 && phase === "lit" ? FIRST_HOLD : HOLD[phase];
    const timer = setTimeout(() => {
      setStep((s) => {
        if (s.phase === "flip") return { n: s.n, phase: "lit" };
        if (s.phase === "lit") return { n: s.n + 1, phase: "leave" };
        if (s.phase === "leave") return { n: s.n, phase: "rest" };
        return { n: s.n, phase: "flip" };
      });
    }, hold);
    return () => clearTimeout(timer);
  }, [active, n, phase]);

  const faceUp = phase === "flip" || phase === "lit";
  const cards: { index: number; transform: string; up: boolean; out: boolean; exit?: ChoiceKind; arriving: boolean }[] = [];
  for (let k = 2; k >= 0; k--) {
    const [x, y, tilt] = REST[k];
    const up = k === 0 && faceUp;
    cards.push({ index: n + k, transform: place(x, y, tilt, 1, up), up, out: false, arriving: k === 2 && phase === "leave" });
  }
  // The card that just left stays on top while it flies out and fades.
  if (phase === "leave" && n > 0) {
    const [x, y, tilt, scale] = EXIT[verdictOf(n - 1)];
    cards.push({ index: n - 1, transform: place(x, y, tilt, scale, true), up: true, out: true, exit: verdictOf(n - 1), arriving: false });
  }
  // The button lit while its card is face up and on its way out; the line keeps the last verdict until the next one.
  const lit = phase === "lit" ? verdictOf(n) : phase === "leave" ? verdictOf(n - 1) : null;
  const said = phase === "lit" ? n : n - 1;

  return (
    <div>
      <div ref={table} aria-hidden className="landing-table">
        {cards.map((c) => (
          <DealtCard key={c.index} index={c.index} id={`${ids}-${c.index}`} transform={c.transform} up={c.up} out={c.out} exit={c.exit} arriving={c.arriving} />
        ))}
      </div>

      {/* Pictures of the deck's buttons (_deck/deck-buttons.tsx), not buttons: sign-in stays the page's only control. */}
      <div aria-hidden className="mt-4 grid grid-cols-4 gap-2">
        {CHOICES.map((c) => (
          <span key={c.kind} className="landing-choice" data-on={lit === c.kind ? "" : undefined}>
            <span className={`flex flex-col items-center gap-0.5 ${choiceTone(c.kind)}`}>
              <ChoiceIcon kind={c.kind} />
              {c.label}
            </span>
            {/* The lit look is a layer that fades in, so only opacity and transform move. */}
            <span className="landing-choice-lit">
              <ChoiceIcon kind={c.kind} />
              {c.label}
            </span>
          </span>
        ))}
      </div>

      {/* One line for the lit button. Hidden under reduced motion, where the list below shows instead. */}
      <p aria-hidden className="landing-line mt-3 h-5 text-center text-[0.8125rem] text-muted">
        {said >= 0 && (
          <span key={said} className="landing-line-words">
            {choiceLine(choiceOf(verdictOf(said)))}
          </span>
        )}
      </p>
      <ul className="sr-only text-center text-[0.8125rem] leading-relaxed text-muted motion-reduce:not-sr-only motion-reduce:mt-3 [@media(max-height:600px)_and_(max-width:47.99rem)]:leading-snug motion-reduce:[@media(max-height:600px)_and_(max-width:47.99rem)]:mt-2">
        {CHOICES.map((c) => (
          <li key={c.kind}>{choiceLine(c)}</li>
        ))}
      </ul>
    </div>
  );
}
