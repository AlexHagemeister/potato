"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ARROW_HEIGHT,
  ARROW_INSET,
  ARROW_WIDTH,
  placeHint,
  placeTabHint,
  TAB_RING_INSET,
  type Box,
  type HintPlacement,
} from "@/core/onboarding/placement";
import { HINTS, hintToShow, isNewSort, type Hint } from "@/core/onboarding/rules";
import { formatTitleKey } from "@/core/title-id";
import { useDeck, viewOf } from "../_deck/store";
import { useInstallState } from "../_install/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { useWhatsNew } from "../_whats-new/store";
import { hideHints, nextHint, noteSort, startOnboarding, stopOnboarding, useOnboarding } from "./store";

/**
 * First-run onboarding (issue 139), a layer in the app shell, in Alex's order: the home-screen steps first (the
 * install prompt, which opens by itself over the deck as it always has), then a hint on each of the four card
 * buttons, then one on the Profile tab. The hints wait until the install prompt has had its chance and is closed,
 * and until What's new (issue 231), which comes after the prompt, is closed too, and then the shell's ask for a
 * username, when there is one (username-ask-layer.tsx).
 * The deck is underneath throughout (VISION invariant 8), and nothing here is modal. Only a new account sees the
 * hints (core's rules), and only once per device.
 */
export function Onboarding({ userId, isNew }: { userId: string; isNew: boolean }) {
  const state = useOnboarding();
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const gate = useLayerGate();
  const deck = useDeck();
  const pathname = usePathname();
  const onDeck = pathname === "/";

  useEffect(() => {
    startOnboarding(userId, isNew);
    return stopOnboarding;
  }, [userId, isNew]);

  // The deck counts its sorts (Seen it once its rating is saved), so a higher count is a sort (core's isNewSort). Toast
  // ids are not used: a toast put back after a failed save, or an Undo offered again, is not a sort. The count this
  // mounts with is older sorts'.
  const mine = deck.userId === userId;
  const sorts = mine ? deck.sorts : 0;
  const lastSorts = useRef<number | null>(null);
  // Whether the hint was on screen as of the last render before this one: a sort is made with what was on screen,
  // not with what shows once it is done. Set by the effect below this one, which runs after it.
  const hintWasOnScreen = useRef(false);
  useEffect(() => {
    const was = lastSorts.current;
    lastSorts.current = sorts;
    if (was !== null && isNewSort(was, sorts)) noteSort(hintWasOnScreen.current);
  }, [sorts]);

  const hint = hintToShow(state.progress, install, { pending: whatsNew.notes.length > 0 }, { pending: layerPending(gate) });
  const view = viewOf(deck);
  const onScreen = Boolean(hint && state.progress && onDeck && mine && view.kind === "card");
  useEffect(() => {
    hintWasOnScreen.current = onScreen;
  });
  if (!hint || !state.progress || !onScreen || view.kind !== "card") return null;
  return <HintLayer hint={hint} index={state.progress.hint} measureKey={`${formatTitleKey(view.card)}:${state.progress.hint}`} />;
}

/** The four-button row's inner width: the screen's side padding (globals.css) taken off each side. */
const ROW_INNER = "(100% - var(--screen-pad-left) - var(--screen-pad-right))";

/** Column `i` of the four-button row: the row's own grid (side padding, four columns, gap-2), so it lines up with no measuring. */
const column = (i: number) => ({
  left: `calc(var(--screen-pad-left) + (${ROW_INNER} - 1.5rem) / 4 * ${i} + 0.5rem * ${i})`,
  width: `calc((${ROW_INNER} - 1.5rem) / 4)`,
});

/** The shell's bottom edge: the tab bar (its hairline border included) on top of the bottom safe area. */
const ABOVE_TAB_BAR = "calc(var(--tab-bar-height) + env(safe-area-inset-bottom) + 1px)";

const RING = "rounded-[1.2rem] border-2 border-accent motion-safe:animate-pulse";

/**
 * One hint: a ring around the button or tab it is about, and a label with an arrow pointing at it (core's placeHint
 * and placeTabHint). The label always sits just above the four buttons, so it never covers them or the tab bar. For
 * the Profile tab, under the buttons, the arrow runs on down across the buttons' row to the tab. Never modal, and
 * never in the way of a tap: the ring and the arrow take no taps. The label may cover the card above the buttons
 * while it shows. If it would cover the deck's top row, the Undo toast, or the error notice, it hides
 * and only the ring shows.
 */
function HintLayer({ hint, index, measureKey }: { hint: Hint; index: number; measureKey: string }) {
  const bubble = useRef<HTMLDivElement>(null);
  const safeTop = useRef<HTMLDivElement>(null);
  const { placement, animate, tab } = useHintPlacement(bubble, safeTop, hint, index, measureKey);
  const shown = placement?.kind === "shown" ? placement : null;
  const arrowLength = shown?.arrowLength ?? ARROW_HEIGHT;
  const mid = ARROW_WIDTH / 2;

  return (
    <>
      {/* Where the top safe area ends, for measuring. */}
      <div ref={safeTop} aria-hidden className="pointer-events-none fixed top-[env(safe-area-inset-top)] h-0 w-0" />
      {hint.target === "profile" ? (
        // The ring inside the Profile tab's own box, measured, so it keeps off the buttons' row above the tab bar.
        tab && (
          <div
            aria-hidden
            data-slot="onboarding-ring"
            className={`pointer-events-none fixed z-20 ${RING}`}
            style={{
              left: tab.left + TAB_RING_INSET,
              top: tab.top + TAB_RING_INSET,
              width: tab.right - tab.left - 2 * TAB_RING_INSET,
              height: tab.bottom - tab.top - 2 * TAB_RING_INSET,
            }}
          />
        )
      ) : (
        // The ring around the button, over the deck's own row.
        <div aria-hidden className="pointer-events-none fixed inset-x-0 z-20" style={{ bottom: ABOVE_TAB_BAR, height: "var(--deck-actions-height)" }}>
          <div
            className="absolute top-1/2 h-14 -translate-y-1/2 transition-[left] duration-300 ease-out motion-reduce:transition-none"
            style={column(index)}
          >
            <div data-slot="onboarding-ring" className={`absolute -inset-[3px] ${RING}`} />
          </div>
        </div>
      )}

      <div className="pointer-events-none fixed inset-0 z-20">
        <div
          ref={bubble}
          data-slot="onboarding-hint"
          data-target={hint.target}
          data-placement={shown ? "shown" : "hidden"}
          onKeyDown={(e) => {
            if (e.key === "Escape") hideHints();
          }}
          style={{ left: shown?.left ?? 0, top: shown?.top ?? 0 }}
          className={`absolute w-[min(calc(100%_-_var(--screen-pad-left)_-_var(--screen-pad-right)),17.5rem)] rounded-2xl bg-surface-raised px-4 pt-2.5 pb-3 shadow-[0_8px_30px_rgba(0,0,0,0.6)] ring-1 ring-accent/50 ${
            shown ? "pointer-events-auto" : "invisible"
          } ${animate ? "transition-[left,top] duration-300 ease-out motion-reduce:transition-none" : ""}`}
        >
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-[0.9375rem] font-semibold text-accent">
              {hint.label}
              <span className="ml-2 text-xs font-medium text-muted tabular-nums">
                {index + 1} of {HINTS.length}
              </span>
            </p>
            <button
              type="button"
              onClick={nextHint}
              className="-my-1 h-9 shrink-0 rounded-full bg-accent/15 px-3.5 text-sm font-semibold text-accent"
            >
              Got it
            </button>
            <button
              type="button"
              onClick={hideHints}
              aria-label="Hide tips"
              className="-my-1 -mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted"
            >
              <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          {/* Announced as each hint arrives, without moving focus off the card. */}
          <p role="status" aria-live="polite" className="mt-0.5 text-sm leading-snug">
            <span className="sr-only">
              Tip {index + 1} of {HINTS.length}, {hint.label} {hint.target === "profile" ? "tab" : "button"}:{" "}
            </span>
            <span key={index} className="block transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none">
              {hint.text}
            </span>
          </p>

          {/* The arrow, its tip over the centre of the button or tab the hint is about. Its base covers the label's
              outline where they meet, and its two sides carry the outline on down. For the Profile tab a line runs
              on from there, across the buttons' row, to a head just above the tab's ring. */}
          <svg
            aria-hidden
            data-slot="onboarding-hint-arrow"
            width={ARROW_WIDTH}
            height={arrowLength}
            viewBox={`0 0 ${ARROW_WIDTH} ${arrowLength}`}
            overflow="visible"
            className={`pointer-events-none absolute top-full text-accent/50 ${
              animate ? "transition-[left] duration-300 ease-out motion-reduce:transition-none" : ""
            }`}
            style={{ left: (shown?.arrowX ?? ARROW_INSET) - ARROW_WIDTH / 2 }}
          >
            <path d={`M0 0H${ARROW_WIDTH}L${mid} ${ARROW_HEIGHT}Z`} fill="var(--surface-raised)" />
            <path
              d={`M0.5 0.5L${mid} ${ARROW_HEIGHT - 0.5}L${ARROW_WIDTH - 0.5} 0.5`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinejoin="round"
            />
            {arrowLength > ARROW_HEIGHT && (
              <path
                className="text-accent"
                d={`M${mid} ${ARROW_HEIGHT - 1}V${arrowLength - 1}M${mid - 5} ${arrowLength - 7}L${mid} ${arrowLength - 1}L${mid + 5} ${arrowLength - 7}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </div>
      </div>
    </>
  );
}

/**
 * What the hint's label must never cover, besides the buttons (core's placement keeps it above those): the deck's
 * top row, its Undo toast (over the top of the poster), and its error notice.
 */
const KEEP_CLEAR = ['[data-slot="deck-controls"]', '[data-toast="undo"]', '[data-toast="notice"]'].join(", ");

/** The tab bar's Profile tab. */
const PROFILE_TAB = 'nav[aria-label="Main"] a[href="/profile"]';

/**
 * A measured box in the coordinates the hint's fixed layers are placed in. On a phone that is the screen's. On a
 * computer the app is a column in the middle of the window that holds its own fixed layers (.app-shell in
 * globals.css), so a box is moved by where the layer starts.
 */
function toBox(r: DOMRect, origin: { left: number; top: number }): Box {
  return { top: r.top - origin.top, bottom: r.bottom - origin.top, left: r.left - origin.left, right: r.right - origin.left };
}

const sameBox = (a: Box | null, b: Box | null) =>
  a === b || (a !== null && b !== null && a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right);

/**
 * Where the hint's label goes (core's placeHint, or placeTabHint for the Profile tab): just above the buttons,
 * with the arrow at the target's centre. Measured again on every scroll, resize or rotation, new card, change on the
 * deck (an error notice arriving, say), and change in the label's own size.
 */
function useHintPlacement(
  bubble: React.RefObject<HTMLDivElement | null>,
  safeTop: React.RefObject<HTMLDivElement | null>,
  hint: Hint,
  index: number,
  measureKey: string,
): { placement: HintPlacement | null; animate: boolean; tab: Box | null } {
  // `animate` only once the label has been shown, so it glides from button to button but never in from a corner.
  const [placed, setPlaced] = useState<{ placement: HintPlacement | null; animate: boolean; tab: Box | null }>({
    placement: null,
    animate: false,
    tab: null,
  });
  const current = useRef<{ placement: HintPlacement; tab: Box | null } | null>(null);
  const toTab = hint.target === "profile";
  useLayoutEffect(() => {
    const measure = () => {
      const box = bubble.current;
      // The label's layer covers the app, so its corner is where the hint's coordinates start.
      const origin = box?.parentElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const buttons = Array.from(document.querySelectorAll('[data-slot="deck-actions"] [role="group"] > button'), (el) =>
        toBox(el.getBoundingClientRect(), origin),
      );
      const tabEl = toTab ? document.querySelector(PROFILE_TAB) : null;
      const tab = tabEl ? toBox(tabEl.getBoundingClientRect(), origin) : null;
      // Nothing to measure against yet (the buttons or the tab not in the page): look again on the next frame
      // rather than stay unplaced.
      if (!box || buttons.length === 0 || (toTab && !tab)) {
        later();
        return;
      }
      const common = {
        buttons,
        width: box.offsetWidth,
        height: box.offsetHeight,
        minTop: (safeTop.current?.getBoundingClientRect().top ?? 0) - origin.top + 8,
        keepClear: Array.from(document.querySelectorAll(KEEP_CLEAR), (el) => toBox(el.getBoundingClientRect(), origin)),
      };
      const next = tab ? placeTabHint({ ...common, tab }) : placeHint({ ...common, index });
      const was = current.current?.placement ?? null;
      const same =
        was !== null &&
        sameBox(current.current?.tab ?? null, tab) &&
        next.kind === was.kind &&
        (next.kind === "hidden" ||
          (was.kind === "shown" &&
            next.left === was.left &&
            next.top === was.top &&
            next.arrowX === was.arrowX &&
            next.arrowLength === was.arrowLength));
      if (same) return;
      current.current = { placement: next, tab };
      setPlaced({ placement: next, animate: was?.kind === "shown", tab });
    };
    let frame = 0;
    function later() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }
    measure();
    // Any scroll (the card's own, in the page's main), caught at the document so a page swapped in later counts.
    document.addEventListener("scroll", later, { capture: true, passive: true });
    window.addEventListener("resize", later);
    // The card settles after the first paint, and the label's height changes with its text.
    const resized = new ResizeObserver(later);
    const card = document.querySelector("main article[data-title-key]");
    if (card) resized.observe(card);
    if (bubble.current) resized.observe(bubble.current);
    // A notice or the Undo toast coming or going moves what must stay clear, and the page itself can be swapped in
    // after the hint mounts (back from another tab), so the whole document is watched, not one page's main.
    const changed = new MutationObserver(later);
    changed.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", later, { capture: true });
      window.removeEventListener("resize", later);
      resized.disconnect();
      changed.disconnect();
    };
  }, [bubble, safeTop, index, toTab, measureKey]);
  return placed;
}
