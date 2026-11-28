"use client";

import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ARROW_HEIGHT, ARROW_INSET, ARROW_WIDTH, placeHint, type Box, type HintPlacement } from "@/core/onboarding/placement";
import {
  currentHint,
  HINTS,
  isQuiet,
  nextQuietSince,
  QUIET_MS_BEFORE_INSTALL,
  QUIET_MS_BEFORE_SHEET,
  quietFor,
  remountAfterSheetSave,
  startSortTracker,
  trackSorts,
  type Hint,
  type SortSignals,
  type SortTracker,
} from "@/core/onboarding/rules";
import { titleKey, useDeck, viewOf, type DeckState } from "../_deck/store";
import { ServicesSheet } from "./services-sheet";
import {
  cancelServicesSheet,
  hideHints,
  nextHint,
  noteSortEvents,
  openServicesSheet,
  pageRestarted,
  releaseInstallPrompt,
  startOnboarding,
  stopOnboarding,
  useOnboarding,
} from "./store";

/** How often the shell looks again for a quiet moment while one is awaited. */
const QUIET_POLL_MS = 250;

/**
 * Something on screen that a full-screen sheet would cover: another sheet or menu, anything fullscreen, or the
 * card's trailer, which plays inline once tapped.
 */
function overlayUp(): boolean {
  return (
    document.querySelector('[role="dialog"], [role="menu"], main article iframe') !== null ||
    document.fullscreenElement !== null
  );
}

/** The screen right now, by core's rule (isQuiet). */
function quietNow(deck: DeckState, userId: string, onDeck: boolean): boolean {
  const mine = deck.userId === userId;
  return isQuiet({
    onDeck,
    visible: document.visibilityState === "visible",
    toast: mine && deck.toast !== null,
    undoing: mine && deck.undoing,
    notice: mine && deck.notice !== null,
    overlay: overlayUp(),
  });
}

/**
 * First-run onboarding (issue 139), a layer in the app shell. Nothing stands between sign-in and the first card
 * (VISION invariant 8): the deck loads as usual, and hints point at its four buttons one at a time. After the first
 * few sorts, one sheet asks for the country and streaming services. The home-screen prompt waits until then.
 * Only a new account sees any of it (core's rules), and only once per device.
 */
export function Onboarding({ userId, isNew }: { userId: string; isNew: boolean }) {
  // The server's answer when the shell first rendered. A refresh re-renders the shell once the person has sorted
  // (and so is no longer "new"), and must not stop onboarding midway.
  const [isNewAtStart] = useState(isNew);
  const state = useOnboarding();
  const deck = useDeck();
  const pathname = usePathname();
  const router = useRouter();
  const onDeck = pathname === "/";

  // A layout effect, so the install prompt is held before the shell's mount effect would open it.
  useLayoutEffect(() => {
    startOnboarding(userId, isNewAtStart);
    return stopOnboarding;
  }, [userId, isNewAtStart]);

  // Every sort on the deck shows a new Undo toast (Seen it, once its rating is saved), and how the toast ends says
  // whether the sort stood (core's trackSorts). A toast already up when this mounts is an older sort's.
  const mine = deck.userId === userId;
  const signals: SortSignals = {
    toastId: mine ? (deck.toast?.id ?? null) : null,
    noticeId: mine ? (deck.notice?.id ?? null) : null,
    undoing: mine && deck.undoing,
  };
  const tracker = useRef<SortTracker | null>(null);
  useEffect(() => {
    const now = { toastId: signals.toastId, noticeId: signals.noticeId, undoing: signals.undoing };
    if (!tracker.current) {
      tracker.current = startSortTracker(now);
      return;
    }
    const out = trackSorts(tracker.current, now);
    tracker.current = out.tracker;
    if (out.events.length > 0) noteSortEvents(out.events);
  }, [signals.toastId, signals.noticeId, signals.undoing]);

  // The services sheet, and after it the home-screen prompt, each wait until the screen has been quiet a moment
  // (core's isQuiet): on the deck, no Undo toast or undo on its way, no error notice, and no other sheet, menu,
  // fullscreen, or playing trailer.
  const latest = useRef({ deck, onDeck });
  useLayoutEffect(() => {
    latest.current = { deck, onDeck };
  }, [deck, onDeck]);
  // The quiet is watched the whole time the sheet's read is on its way too, so the sheet shows only if nothing
  // came up at any point during the read, not merely at the moment it lands.
  const sheetDue = state.progress?.stage === "sheet" && !state.sheetOpen;
  const loading = state.sheetOpen && !state.sheetVisible;
  const installDue = state.installWaiting && !state.sheetOpen;
  const awaiting = sheetDue || loading || installDue;
  const quietSince = useRef<number | null>(null);
  useEffect(() => {
    if (!awaiting) {
      quietSince.current = null;
      return;
    }
    const look = () => {
      const now = Date.now();
      quietSince.current = nextQuietSince(quietSince.current, quietNow(latest.current.deck, userId, latest.current.onDeck), now);
      return now;
    };
    const check = () => {
      const now = look();
      if (sheetDue && quietFor(quietSince.current, now, QUIET_MS_BEFORE_SHEET)) {
        const openedAt = now;
        openServicesSheet(() => {
          look();
          return quietSince.current !== null && quietSince.current <= openedAt;
        });
      } else if (installDue && quietFor(quietSince.current, now, QUIET_MS_BEFORE_INSTALL)) {
        releaseInstallPrompt();
      }
    };
    check();
    const timer = setInterval(check, QUIET_POLL_MS);
    return () => clearInterval(timer);
  }, [awaiting, sheetDue, installDue, userId]);

  // The sheet belongs to the deck. Leaving it (another tab, or Back) puts the sheet away unfinished, so it never
  // shows over Profile's own settings form, and it opens again, read fresh, on the deck.
  useEffect(() => {
    if (!onDeck && state.sheetOpen) cancelServicesSheet();
  }, [onDeck, state.sheetOpen]);

  // When the sheet shows, the router's cache of other pages goes. A Profile page cached earlier holds the services
  // as they were then, and history Back restores a cached page as it was: its form would then save that old
  // selection over whatever the sheet saves. Each change in the sheet refreshes again once saved (noteSheetChange).
  const sheetShown = state.sheetVisible && onDeck;
  useEffect(() => {
    if (sheetShown) router.refresh();
  }, [sheetShown, router]);

  // A sheet save that landed only after the person left the deck: the page they reached may have read the
  // settings before it, and its form keeps what it first read. The page is refreshed, and once the fresh data is
  // in, started over (PageRestart), so its form reads what the sheet saved.
  const [restarting, startRestart] = useTransition();
  const restartStarted = useRef(false);
  useEffect(() => {
    if (!state.pageRestartDue || restartStarted.current) return;
    if (!remountAfterSheetSave({ leftDeckWhileSaving: true, onDeck })) {
      pageRestarted(false);
      router.refresh();
      return;
    }
    restartStarted.current = true;
    startRestart(() => router.refresh());
  }, [state.pageRestartDue, onDeck, router]);
  useEffect(() => {
    if (!restartStarted.current || restarting) return;
    restartStarted.current = false;
    pageRestarted(true);
  }, [restarting]);

  if (!state.progress && !state.sheetVisible) return null;
  const hint = state.progress ? currentHint(state.progress) : null;
  const view = viewOf(deck);
  const showHint = hint !== null && onDeck && mine && view.kind === "card";
  return (
    <>
      {showHint && view.kind === "card" && <HintLayer hint={hint} index={state.progress!.hint} cardKey={titleKey(view.card)} />}
      {state.sheetVisible && onDeck && <ServicesSheet data={state.sheetData} onRefresh={() => router.refresh()} />}
    </>
  );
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

/**
 * The hint for one button: a ring around the button, and a label just above it with an arrow pointing at it
 * (core's placeHint). Never modal, and never in the way of a tap: the ring and the arrow take no taps, and the
 * label sits above the buttons. It may cover the card above them while it shows. If it would cover the deck's top
 * row (where the Undo toast shows) or the error notice, it hides and only the ring shows.
 */
function HintLayer({ hint, index, cardKey }: { hint: Hint; index: number; cardKey: string }) {
  const bubble = useRef<HTMLDivElement>(null);
  const safeTop = useRef<HTMLDivElement>(null);
  const { placement, animate } = useHintPlacement(bubble, safeTop, index, `${cardKey}:${index}`);
  const shown = placement?.kind === "shown" ? placement : null;

  return (
    <>
      {/* Where the top safe area ends, for measuring. */}
      <div ref={safeTop} aria-hidden className="pointer-events-none fixed top-[env(safe-area-inset-top)] h-0 w-0" />
      {/* The ring around the button, over the deck's own row. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 z-20" style={{ bottom: ABOVE_TAB_BAR, height: "var(--deck-actions-height)" }}>
        <div
          className="absolute top-1/2 h-14 -translate-y-1/2 transition-[left] duration-300 ease-out motion-reduce:transition-none"
          style={column(index)}
        >
          <div className="absolute -inset-[3px] rounded-[1.2rem] border-2 border-accent motion-safe:animate-pulse" />
        </div>
      </div>

      <div className="pointer-events-none fixed inset-0 z-20">
        <div
          ref={bubble}
          data-slot="onboarding-hint"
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
              Tip {index + 1} of {HINTS.length}, {hint.label} button:{" "}
            </span>
            <span key={index} className="block transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none">
              {hint.text}
            </span>
          </p>

          {/* The arrow, its tip over the centre of the button the hint is about. Its base covers the label's
              outline where they meet, and its two sides carry the outline on down to the tip. */}
          <svg
            aria-hidden
            data-slot="onboarding-hint-arrow"
            width={ARROW_WIDTH}
            height={ARROW_HEIGHT}
            viewBox={`0 0 ${ARROW_WIDTH} ${ARROW_HEIGHT}`}
            overflow="visible"
            className={`pointer-events-none absolute top-full text-accent/50 ${
              animate ? "transition-[left] duration-300 ease-out motion-reduce:transition-none" : ""
            }`}
            style={{ left: (shown?.arrowX ?? ARROW_INSET) - ARROW_WIDTH / 2 }}
          >
            <path d={`M0 0H${ARROW_WIDTH}L${ARROW_WIDTH / 2} ${ARROW_HEIGHT}Z`} fill="var(--surface-raised)" />
            <path
              d={`M0.5 0.5L${ARROW_WIDTH / 2} ${ARROW_HEIGHT - 0.5}L${ARROW_WIDTH - 0.5} 0.5`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>
    </>
  );
}

/**
 * What the hint's label must never cover, besides the buttons (core's placeHint keeps it above those): the deck's
 * top row, where the Undo toast shows, and its error notice.
 */
const KEEP_CLEAR = ['[data-slot="deck-controls"]', '[data-toast="notice"]'].join(", ");

function toBox(r: DOMRect): Box {
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
}

/**
 * Where the hint's label goes (core's placeHint): just above the buttons, centred on the one it is about, inside
 * the row's edges, with the arrow at that button's centre. Measured again on every scroll, resize or rotation, new
 * card, change on the deck (an error notice arriving, say), and change in the label's own size.
 */
function useHintPlacement(
  bubble: React.RefObject<HTMLDivElement | null>,
  safeTop: React.RefObject<HTMLDivElement | null>,
  index: number,
  measureKey: string,
): { placement: HintPlacement | null; animate: boolean } {
  // `animate` only once the label has been shown, so it glides from button to button but never in from a corner.
  const [placed, setPlaced] = useState<{ placement: HintPlacement | null; animate: boolean }>({ placement: null, animate: false });
  const current = useRef<HintPlacement | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const box = bubble.current;
      const buttons = Array.from(document.querySelectorAll('[data-slot="deck-actions"] [role="group"] > button'), (el) =>
        toBox(el.getBoundingClientRect()),
      );
      if (!box || buttons.length === 0) return;
      const next = placeHint({
        buttons,
        index,
        width: box.offsetWidth,
        height: box.offsetHeight,
        minTop: (safeTop.current?.getBoundingClientRect().top ?? 0) + 8,
        keepClear: Array.from(document.querySelectorAll(KEEP_CLEAR), (el) => toBox(el.getBoundingClientRect())),
      });
      const was = current.current;
      const same =
        was !== null &&
        next.kind === was.kind &&
        (next.kind === "hidden" ||
          (was.kind === "shown" && next.left === was.left && next.top === was.top && next.arrowX === was.arrowX));
      if (same) return;
      current.current = next;
      setPlaced({ placement: next, animate: was?.kind === "shown" });
    };
    measure();
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const main = document.querySelector("main");
    main?.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    // The card settles after the first paint, and the label's height changes with its text.
    const resized = new ResizeObserver(later);
    const card = document.querySelector("main article[data-title-key]");
    if (card) resized.observe(card);
    if (bubble.current) resized.observe(bubble.current);
    // A notice or the Undo toast coming or going moves what must stay clear.
    const changed = new MutationObserver(later);
    if (main) changed.observe(main, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      main?.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
      resized.disconnect();
      changed.disconnect();
    };
  }, [bubble, safeTop, index, measureKey]);
  return placed;
}

/**
 * The shell's page, keyed so onboarding can start it over: only after a services save from the sheet landed once
 * the person had already left the deck (see Onboarding). Otherwise the key never changes, and pages mount and
 * stay mounted exactly as without it.
 */
export function PageRestart({ children }: { children: ReactNode }) {
  const { pageEpoch } = useOnboarding();
  return <Fragment key={pageEpoch}>{children}</Fragment>;
}
