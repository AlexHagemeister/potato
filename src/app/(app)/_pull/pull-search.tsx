"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type TouchEvent as ReactTouchEvent } from "react";
import { flushSync } from "react-dom";
import { useInstallState } from "../_install/store";
import { useOnboarding } from "../_onboarding/store";
import { useNotificationsAsk } from "../_notifications/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { useWhatsNew } from "../_whats-new/store";
import { forgetKeptResults, SearchScreen } from "../search/search-screen";
import { holdsScroll, IDLE, isMainScreen, PULL_SLOP, pullDropped, pullStep, revealFor, type Pull } from "./gesture";

/**
 * Search by pulling down (issue 252). Loaded through pull-search-loader.tsx, in the browser only. The tab bar has no
 * Search tab: this is how search opens.
 *
 * The search bar is tucked above the screen. On a main screen (the four tabs), a pull down from the very top of the
 * screen's scroller, with no sheet or menu open, slides the screen down with the finger and shows the bar above it
 * (the rules of the pull are in gesture.ts). Let go far enough and the bar stays, with the box focused and the screen
 * still there below it, pushed down and dimmed. Let go short of that and the screen springs back. While the box is
 * empty, the screen below is the screen: a tap on it, or a pull back up, puts it back in its place. Once there is text,
 * the results take the space below the bar; clearing the text shows the screen again. Cancel puts the screen back just
 * as it was: only a transform moves it, so the same card and the same scroll are there. Search itself is the Search
 * page's screen (search/search-screen.tsx), placed in the bar and the space below it.
 *
 * A result opens its title card as before. The history entry of the screen search was opened over is marked with the
 * query first, so Back from the card brings search back over that screen with the same query, rows, and scroll (the
 * rows are kept by search-screen.tsx, as for the Search page). Cancel then returns to the screen. A tab tap that lands
 * on the same screen finds no mark, so search stays closed.
 *
 * Where there is no touch input (a mouse), a magnifier in the top corner opens the same search. On a touch screen it
 * is visually hidden but still there, so a screen reader always finds a Search button. An in-app link to the Search
 * page from a main screen opens search here too. An old link from outside still lands on the Search page, which works
 * as it always has.
 *
 * Once per device, a hint at the top teaches the pull. It never takes a touch: a tap on it reaches whatever is under
 * it, and a pull that starts on it is a pull on the screen. It goes at the person's first touch anywhere (a pull, a
 * tap, a tab), so it never follows a tab switch onto another screen.
 */

/** The key in a history entry's state that says search was open over it when a result was tapped, and with what query. */
const MARK = "__pullSearch";

/** Marks this device as having been shown the hint. */
const HINT_KEY = "potato:pull-search-hint";

/** The spring the screen and the bar settle with after a release, a tap, or Cancel. */
const SPRING_MS = 280;
const SPRING = `transform ${SPRING_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity ${SPRING_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;

/** How dark the screen gets under the open bar. */
const DIM = 0.35;

/** `animate`: the screen slides into place (a pull, a tap); false when it should just be there (Back from a card). */
type Open = { query: string; on: string; animate: boolean };

function markOf(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[MARK];
  return typeof value === "string" ? value : null;
}

/**
 * Writes or clears the mark on the current history entry. Next's own state rides along (it carries `__NA`), so Next
 * passes the write straight through and the address doesn't change (the same as lists-screen.tsx's scroll position).
 */
function writeMark(query: string | null) {
  const state = window.history.state as Record<string, unknown> | null;
  if (!state) return;
  if (query === null && !(MARK in state)) return;
  const next = { ...state };
  if (query === null) delete next[MARK];
  else next[MARK] = query;
  try {
    window.history.replaceState(next, "");
  } catch {
    // Safari limits history writes. Search then just doesn't come back on Back.
  }
}

/** Whether the touch landed where a pull may start: inside the screen's scroller, with it and everything between at the top. */
function atTop(target: EventTarget | null, main: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  while (el) {
    if (el.scrollTop > 0) return false;
    if (el === main) return true;
    el = el.parentElement;
  }
  return false;
}

/** A sheet (filters, sort, rating, What's new, the home-screen steps) or a menu (the deck's mode) is open. */
function somethingOpen(): boolean {
  return document.querySelector('[aria-modal="true"], [role="menu"]') !== null;
}

/** The layout's wrapper around the current screen: what a pull slides down. */
function screenEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-slot="screen"]');
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(pointer: coarse)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
}

function MagnifierIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </svg>
  );
}

export default function PullSearch() {
  const pathname = usePathname();
  const [open, setOpen] = useState<Open | null>(null);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  // Bumped each time search closes, so the next opening starts from an empty box.
  const [generation, setGeneration] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  // A finger is moving the screen: nothing else puts it anywhere until it lets go.
  const dragging = useRef(false);
  // How the next close leaves: sliding back (Cancel, a tap, a pull up) or at once (a navigation).
  const exit = useRef<"slide" | "instant">("instant");
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hint = useHint(pathname, open !== null);
  const endHint = hint.end;

  // Search is over one screen. A navigation to another (a result's card, a tab) takes it down; Back to the screen it
  // was marked on brings it back (the popstate listener below).
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (open && open.on !== pathname) {
      setOpen(null);
      setGeneration((n) => n + 1);
    }
  }

  // The only writers of the screen's, the bar's, and the dim's positions. Only transform and opacity move, so a phone
  // runs them on the compositor.

  /** The screen `reveal` pixels down, and the bar and the dim following it. */
  const paint = useCallback((reveal: number, animate: boolean) => {
    clearTimeout(settleTimer.current);
    const screen = screenEl();
    const height = bar.current?.offsetHeight ?? 0;
    const transition = animate && !reducedMotion() ? SPRING : "none";
    if (screen) {
      screen.style.transition = transition;
      screen.style.transform = `translate3d(0, ${reveal}px, 0)`;
      screen.style.willChange = "transform";
    }
    if (frame.current) {
      frame.current.style.transition = transition;
      frame.current.style.visibility = "visible";
      frame.current.style.transform = `translate3d(0, ${Math.min(reveal, height) - height}px, 0)`;
    }
    if (dim.current) {
      dim.current.style.transition = transition;
      dim.current.style.opacity = String(height > 0 ? Math.min(1, reveal / height) * DIM : 0);
    }
  }, []);

  /** Everything at rest with search closed. The screen keeps no transform: one would move the fixed sheets inside it. */
  const rest = useCallback(() => {
    clearTimeout(settleTimer.current);
    const screen = screenEl();
    if (screen) {
      screen.style.transition = "";
      screen.style.transform = "";
      screen.style.willChange = "";
    }
    if (frame.current) {
      frame.current.style.transition = "";
      frame.current.style.transform = "translate3d(0, -100%, 0)";
      frame.current.style.visibility = "hidden";
    }
    if (dim.current) {
      dim.current.style.transition = "";
      dim.current.style.opacity = "0";
    }
  }, []);

  /** Closed: the screen slides back up and then rests, or rests now. A timer, not transitionend, so it always finishes. */
  const settleClosed = useCallback(
    (slide: boolean) => {
      if (!slide || reducedMotion()) return rest();
      paint(0, true);
      settleTimer.current = setTimeout(rest, SPRING_MS + 40);
    },
    [paint, rest],
  );

  /** Puts everything where `open` says, whenever it or the screen changes. A finger moving the screen goes first. */
  useLayoutEffect(() => {
    if (dragging.current) return;
    if (open && open.on === pathname) {
      paint(bar.current?.offsetHeight ?? 0, open.animate);
    } else {
      const slide = exit.current === "slide";
      exit.current = "instant";
      settleClosed(slide);
    }
  }, [open, pathname, paint, settleClosed]);

  // Leaving the screen, the screen is put back.
  useLayoutEffect(() => rest, [rest]);

  /** Opens search over this screen. Inside a tap or a pull, `focus` brings the keyboard up: the focus must happen now, in the gesture. */
  const openSearch = useCallback(
    (query: string, focus: boolean) => {
      dragging.current = false;
      if (layer.current) layer.current.inert = false;
      flushSync(() => setOpen({ query, on: window.location.pathname, animate: true }));
      if (focus) inputRef.current?.focus({ preventScroll: true });
      endHint();
    },
    [endHint],
  );

  const close = useCallback(() => {
    inputRef.current?.blur();
    forgetKeptResults();
    writeMark(null);
    exit.current = "slide";
    setOpen(null);
    setGeneration((n) => n + 1);
  }, []);

  // A mark left on this entry by an earlier page load (a reload keeps history state) would bring search back on a
  // later Back. This load starts without it.
  useEffect(() => {
    writeMark(null);
  }, []);

  // Back to the entry search was open over when a result was tapped: search comes back with that query, its rows, and
  // its scroll. Back anywhere else while search is open takes it down.
  useEffect(() => {
    const onPop = () => {
      const query = markOf(window.history.state);
      if (query !== null && isMainScreen(window.location.pathname)) {
        setOpen({ query, on: window.location.pathname, animate: false });
      } else if (openRef.current) {
        forgetKeptResults();
        setOpen(null);
        setGeneration((n) => n + 1);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const onMain = isMainScreen(pathname);

  // The pull down. Listening only on a main screen. touchmove is not passive: once a touch at the top of the screen
  // heads down, the browser's own bounce is stopped, so the screen moves with the finger once, not twice.
  useEffect(() => {
    if (!onMain) return;
    let pull: Pull = IDLE;
    let height = 0;
    const main = () => document.querySelector("main");
    // A tap outside the deck's mode menu closes it on pointerdown, which comes before touchstart. So what was open is
    // read at pointerdown too (capture, ahead of the menu's own listener): a touch that closes a menu is not a pull.
    let openAtDown = false;
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") openAtDown = somethingOpen();
    };
    const onStart = (e: TouchEvent) => {
      const scroller = main();
      const touch = e.touches[0];
      const canPull =
        scroller !== null &&
        openRef.current === null &&
        isMainScreen(window.location.pathname) &&
        scroller.contains(e.target as Node) &&
        !openAtDown &&
        !somethingOpen() &&
        atTop(e.target, scroller);
      openAtDown = false;
      if (canPull) height = bar.current?.offsetHeight ?? 0;
      const before = pull;
      pull = pullStep(pull, { kind: "start", x: touch?.clientX ?? 0, y: touch?.clientY ?? 0, canPull, fingers: e.touches.length }).next;
      // A second finger mid-pull ends it: the screen goes back.
      if (pullDropped(before, pull)) {
        dragging.current = false;
        settleClosed(true);
      }
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      const scroller = main();
      const before = pull;
      pull = pullStep(pull, { kind: "move", x: touch.clientX, y: touch.clientY, atTop: scroller !== null && atTop(e.target, scroller) }).next;
      if (pull.kind === "pulling") {
        dragging.current = true;
        paint(revealFor(pull, height), false);
      } else if (pullDropped(before, pull)) {
        // The content scrolled after all: the pull is over.
        dragging.current = false;
        settleClosed(true);
      }
      // A pull, or a touch at the top already a few pixels on its way down (nothing can scroll that way, and the bounce
      // would start now). A smaller move, the jitter of a tap or the start of a flick up, is left to the browser.
      if (holdsScroll(pull, touch.clientX, touch.clientY) && e.cancelable) e.preventDefault();
    };
    const onEnd = (e: TouchEvent) => {
      const scroller = main();
      const wasPulling = pull.kind === "pulling";
      const result = pullStep(pull, { kind: "end", atTop: scroller !== null && atTop(e.target, scroller), fingers: e.touches.length });
      pull = result.next;
      // In the touchend itself, so the focus counts as the person's own and the keyboard comes up.
      if (result.fire) openSearch("", true);
      else if (wasPulling) {
        dragging.current = false;
        settleClosed(true);
      }
    };
    const onCancel = () => {
      const wasPulling = pull.kind === "pulling";
      pull = pullStep(pull, { kind: "cancel" }).next;
      if (wasPulling) {
        dragging.current = false;
        settleClosed(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      if (dragging.current) {
        dragging.current = false;
        rest();
      }
    };
  }, [onMain, paint, rest, settleClosed, openSearch]);

  // An in-app link to the Search page (the deck's "Find titles to rate") opens search here, with the keyboard up.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (openRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!isMainScreen(window.location.pathname)) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link) return;
      const to = new URL(link.href);
      if (to.origin !== window.location.origin || to.pathname !== "/search") return;
      e.preventDefault();
      e.stopPropagation();
      openSearch((to.searchParams.get("q") ?? "").trim(), true);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [openSearch]);

  // Escape closes search, as it closes a sheet.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  // Pulling back up on an empty box (on the bar or the screen below it) slides the screen back up with the finger,
  // and closes search once it has gone far enough.
  const upPull = useRef<Pull>(IDLE);
  const upHeight = useRef(0);
  const onUpStart = (e: ReactTouchEvent) => {
    const touch = e.touches[0];
    const empty = (inputRef.current?.value ?? "").trim() === "";
    const before = upPull.current;
    upPull.current = pullStep(upPull.current, { kind: "start", x: touch?.clientX ?? 0, y: touch?.clientY ?? 0, canPull: empty, fingers: e.touches.length }, "up").next;
    // A second finger mid-pull ends it: search stays open, and the screen goes back under the bar.
    if (pullDropped(before, upPull.current)) {
      dragging.current = false;
      paint(upHeight.current, true);
      return;
    }
    upHeight.current = bar.current?.offsetHeight ?? 0;
  };
  const onUpMove = (e: ReactTouchEvent) => {
    const touch = e.touches[0];
    if (!touch) return;
    upPull.current = pullStep(upPull.current, { kind: "move", x: touch.clientX, y: touch.clientY, atTop: true }, "up").next;
    if (upPull.current.kind === "pulling") {
      dragging.current = true;
      paint(Math.max(0, upHeight.current - Math.max(0, upPull.current.distance - PULL_SLOP)), false);
    }
  };
  const onUpEnd = (e: ReactTouchEvent | null) => {
    const wasPulling = upPull.current.kind === "pulling";
    const result = e
      ? pullStep(upPull.current, { kind: "end", atTop: true, fingers: e.touches.length }, "up")
      : pullStep(upPull.current, { kind: "cancel" }, "up");
    upPull.current = result.next;
    if (!wasPulling) return;
    dragging.current = false;
    if (result.fire) close();
    else paint(upHeight.current, true);
  };

  const showing = open !== null && open.on === pathname;
  const shownQuery = showing ? open.query : "";

  return (
    <>
      {/* The magnifier: in the top corner where there is no touch input, visually hidden (but there) on a touch screen. */}
      {onMain && !showing && (
        <div className="sr-only shrink-0 [@media(hover:hover)_and_(pointer:fine)]:not-sr-only">
          <div className="flex justify-end pt-2 pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)]">
            <button
              type="button"
              aria-label="Search"
              onClick={() => openSearch("", true)}
              className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-foreground"
            >
              <MagnifierIcon size={22} />
            </button>
          </div>
        </div>
      )}

      {onMain && hint.up && !showing && (
        // Below each screen's top row (the deck's controls, a tab's title), with its arrow running up to the top edge,
        // where the pull starts (hints sit by their element and point at it). The arrow runs up the gap between a
        // screen's title and the deck's controls, so it reaches the edge without seeming to point at either. It may
        // sit over a screen's first control (Lists' list row, Friends' search box, Profile's name card), so none of it
        // takes a touch: the touch goes to the control or the screen under it, and ends the hint.
        <div className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top)] z-30 flex flex-col items-center px-4">
          <svg
            width="16"
            height="56"
            viewBox="0 0 16 56"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="mr-[6rem] text-accent"
            aria-hidden
          >
            <path d="M8 55V2M2 8l6-6 6 6" />
          </svg>
          <div role="status" className="rounded-full bg-surface-raised px-4 py-2.5 shadow-[0_8px_30px_rgba(0,0,0,0.6)] ring-1 ring-hairline">
            <p className="text-sm font-medium">Pull down from the top to dig up any title</p>
          </div>
        </div>
      )}

      {onMain && (
        // Always here on a main screen, tucked above it, so a pull can show it and focus its box in the same touch.
        // Closed, it is inert, and it carries no dialog role (a pull never starts while a dialog is open).
        <div
          ref={layer}
          role={showing ? "dialog" : undefined}
          aria-modal={showing ? "true" : undefined}
          aria-label={showing ? "Search" : undefined}
          inert={!showing}
          onClickCapture={(e) => {
            // A result is about to open its card: mark this entry, so Back brings search back here.
            const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
            if (link && new URL(link.href).pathname.startsWith("/title/")) writeMark((inputRef.current?.value ?? "").trim());
          }}
          onTouchStart={onUpStart}
          onTouchMove={onUpMove}
          onTouchEnd={onUpEnd}
          onTouchCancel={() => onUpEnd(null)}
        >
          {/* Over the screen (and the tab bar) below the bar. A tap on it closes search. */}
          <div
            ref={dim}
            aria-hidden
            onClick={close}
            style={{ opacity: 0 }}
            className={`fixed inset-0 z-[44] bg-black ${showing ? "" : "pointer-events-none"}`}
          />
          <div
            ref={frame}
            style={{ transform: "translate3d(0, -100%, 0)", visibility: "hidden" }}
            className="pointer-events-none fixed inset-0 z-[45] flex flex-col"
          >
            <SearchScreen
              key={`${generation}:${shownQuery}`}
              initialQuery={shownQuery}
              overlay={{
                inputRef,
                trailing: (
                  <button type="button" onClick={close} className="-mr-2 h-11 shrink-0 px-2 font-medium text-accent">
                    Cancel
                  </button>
                ),
                frame: (box, results) => (
                  <>
                    <div
                      ref={bar}
                      className={`shrink-0 bg-background pt-[calc(env(safe-area-inset-top)+0.75rem)] pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)] ${showing ? "pointer-events-auto" : ""}`}
                    >
                      {box}
                    </div>
                    {results !== null && (
                      // The rows scroll here, below the bar, in the space the screen had.
                      <div
                        data-search-scroller
                        className="pointer-events-auto min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)]"
                      >
                        {results}
                      </div>
                    )}
                  </>
                ),
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The hint that teaches the pull. Touch screens only. Once per device: it comes up on the first page load where
 * nothing else of the shell is waiting its turn (the home-screen steps, What's new, the ask for a username, first-run
 * onboarding's hints), stays until the person's first touch anywhere, and never comes back.
 */
function useHint(pathname: string, searchOpen: boolean): { up: boolean; end: () => void } {
  const coarse = useCoarsePointer();
  const notificationsAsk = useNotificationsAsk();
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const gate = useLayerGate();
  const onboarding = useOnboarding();
  // "unread": not shown on this device yet. "up": showing on this load. "done": shown before, or ended on this load.
  const [stage, setStage] = useState<"unknown" | "unread" | "up" | "done">("unknown");

  useEffect(() => {
    let shown = true;
    try {
      shown = window.localStorage.getItem(HINT_KEY) !== null;
    } catch {
      // Storage that can't keep a mark: never show it, rather than on every load.
    }
    // Read once on mount: storage isn't something React can subscribe to.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStage(shown ? "done" : "unread");
  }, []);

  const clear =
    coarse &&
    install.checked &&
    !install.open &&
    whatsNew.notes.length === 0 &&
    !layerPending(gate) &&
    notificationsAsk !== "due" &&
    notificationsAsk !== "up" &&
    onboarding.progress === null &&
    isMainScreen(pathname) &&
    !searchOpen;

  useEffect(() => {
    if (stage !== "unread" || !clear) return;
    try {
      window.localStorage.setItem(HINT_KEY, new Date().toISOString());
    } catch {
      return;
    }
    // Shown now, once: the mark is written as it comes up.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStage("up");
  }, [stage, clear]);

  // A touch while it shows, or a pull. A pull made before the hint ever showed counts too: the pull is already known.
  const end = useCallback(() => {
    setStage((s) => {
      if (s !== "up" && s !== "unread") return s;
      try {
        window.localStorage.setItem(HINT_KEY, new Date().toISOString());
      } catch {
        // Nothing to keep it in: the hint never shows on such storage anyway.
      }
      return "done";
    });
  }, []);
  // Any touch ends it: a pull, a tap on a control under it, a tab. Capture, so it is seen before anything else
  // handles the touch. Nothing is stopped: the touch goes on to whatever it landed on.
  useEffect(() => {
    if (stage !== "up") return;
    document.addEventListener("pointerdown", end, { capture: true, passive: true });
    return () => document.removeEventListener("pointerdown", end, { capture: true });
  }, [stage, end]);

  return { up: stage === "up", end };
}
