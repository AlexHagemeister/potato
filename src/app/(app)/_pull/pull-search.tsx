"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type TouchEvent as ReactTouchEvent } from "react";
import { flushSync } from "react-dom";
import { useInstallState } from "../_install/store";
import { useOnboarding } from "../_onboarding/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { useWhatsNew } from "../_whats-new/store";
import { forgetKeptResults, SearchScreen } from "../search/search-screen";
import { IDLE, isMainScreen, pullProgress, pullStep, type Pull } from "./gesture";

/**
 * Search by pulling down (issue 252), behind the `pull-search` flag. Loaded through _shell/extra-shell.tsx only for
 * an account that has the flag on, so none of this, its words included, reaches anyone else. For those accounts the
 * tab bar has no Search tab (the layout leaves it out).
 *
 * On a main screen (the four tabs), a pull down from the very top of the screen's scroller, with no sheet or menu
 * open, opens search over the screen with the box focused. The rules of the pull are in gesture.ts. The screen stays
 * mounted underneath, so Cancel (or pulling back up on an empty box) finds it just as it was: the same card, the same
 * scroll. Search itself is the Search page's screen (search/search-screen.tsx), run over this screen.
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

type Open = { query: string; on: string; focus: boolean };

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
  const inputRef = useRef<HTMLInputElement>(null);
  const indicator = useRef<HTMLDivElement>(null);
  const hint = useHint(pathname, open !== null);
  const endHint = hint.end;

  // Search is over one screen. A navigation to another (a result's card) takes it down; Back to the screen it was
  // marked on brings it back (the popstate listener below).
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (open && open.on !== pathname) setOpen(null);
  }

  /** Opens search over this screen. Inside a tap or a pull, `focus` brings the keyboard up: the focus must happen now, in the gesture. */
  const openRefFn = useRef<(query: string, focus: boolean) => void>(() => {});
  useEffect(() => {
    openRefFn.current = (query: string, focus: boolean) => {
      flushSync(() => setOpen({ query, on: window.location.pathname, focus }));
      if (focus) inputRef.current?.focus({ preventScroll: true });
      endHint();
    };
  }, [endHint]);

  function close() {
    inputRef.current?.blur();
    forgetKeptResults();
    writeMark(null);
    setOpen(null);
  }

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
        setOpen({ query, on: window.location.pathname, focus: false });
      } else if (openRef.current) {
        forgetKeptResults();
        setOpen(null);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The pull. Passive listeners: they never hold up a scroll, and the browser's own bounce at the top stays.
  useEffect(() => {
    let pull: Pull = IDLE;
    const show = (progress: number) => {
      const el = indicator.current;
      if (!el) return;
      el.style.opacity = String(progress);
      el.style.transform = `translate(-50%, ${Math.round(progress * 56) - 48}px)`;
      el.dataset.ready = progress >= 1 ? "true" : "false";
    };
    const step = (event: Parameters<typeof pullStep>[1]) => {
      const result = pullStep(pull, event);
      pull = result.next;
      show(pullProgress(pull));
      return result.fire;
    };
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
      step({ kind: "start", x: touch?.clientX ?? 0, y: touch?.clientY ?? 0, canPull, fingers: e.touches.length });
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      const scroller = main();
      step({ kind: "move", x: touch.clientX, y: touch.clientY, atTop: scroller !== null && atTop(e.target, scroller) });
    };
    const onEnd = (e: TouchEvent) => {
      const scroller = main();
      const fire = step({ kind: "end", atTop: scroller !== null && atTop(e.target, scroller), fingers: e.touches.length });
      // In the touchend itself, so the focus counts as the person's own and the keyboard comes up.
      if (fire) openRefFn.current("", true);
    };
    const onCancel = () => {
      step({ kind: "cancel" });
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
    };
  }, []);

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
      openRefFn.current((to.searchParams.get("q") ?? "").trim(), true);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // Escape closes search, as it closes a sheet.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Pulling back up on an empty box closes search.
  const upPull = useRef<Pull>(IDLE);
  const upStep = (event: Parameters<typeof pullStep>[1]) => {
    const result = pullStep(upPull.current, event, "up");
    upPull.current = result.next;
    if (result.fire) close();
  };
  const onUpStart = (e: ReactTouchEvent) => {
    const touch = e.touches[0];
    const empty = (inputRef.current?.value ?? "").trim() === "";
    upStep({ kind: "start", x: touch?.clientX ?? 0, y: touch?.clientY ?? 0, canPull: empty, fingers: e.touches.length });
  };
  const onUpMove = (e: ReactTouchEvent) => {
    const touch = e.touches[0];
    if (touch) upStep({ kind: "move", x: touch.clientX, y: touch.clientY, atTop: true });
  };
  const onUpEnd = (e: ReactTouchEvent) => upStep({ kind: "end", atTop: true, fingers: e.touches.length });

  const onMain = isMainScreen(pathname);
  const showing = open !== null && open.on === pathname;

  return (
    <>
      {/* The magnifier: in the top corner where there is no touch input, visually hidden (but there) on a touch screen. */}
      {onMain && !showing && (
        <div className="sr-only shrink-0 [@media(hover:hover)_and_(pointer:fine)]:not-sr-only">
          <div className="flex justify-end pt-2 pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)]">
            <button
              type="button"
              aria-label="Search"
              onClick={() => openRefFn.current("", true)}
              className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-foreground"
            >
              <MagnifierIcon size={22} />
            </button>
          </div>
        </div>
      )}

      {/* Follows the finger during a pull, and fills in once letting go would open search. */}
      <div
        ref={indicator}
        aria-hidden
        data-ready="false"
        style={{ opacity: 0, transform: "translate(-50%, -48px)" }}
        className="pointer-events-none fixed top-[env(safe-area-inset-top)] left-1/2 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-surface-raised text-muted shadow-lg shadow-black/40 data-[ready=true]:bg-accent data-[ready=true]:text-background"
      >
        <MagnifierIcon />
      </div>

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

      {showing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search"
          // The top inset is outside the scroller, so rows scrolled up go under the box and never show above it.
          className="fixed inset-0 z-[45] flex flex-col bg-background pt-[calc(env(safe-area-inset-top)+0.75rem)]"
          onClickCapture={(e) => {
            // A result is about to open its card: mark this entry, so Back brings search back here.
            const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
            if (link && new URL(link.href).pathname.startsWith("/title/")) writeMark((inputRef.current?.value ?? "").trim());
          }}
          onTouchStart={onUpStart}
          onTouchMove={onUpMove}
          onTouchEnd={onUpEnd}
          onTouchCancel={() => upStep({ kind: "cancel" })}
        >
          <div
            data-search-scroller
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)]"
          >
            <SearchScreen
              key={`${open.on}:${open.query}`}
              initialQuery={open.query}
              overlay={{
                inputRef,
                trailing: (
                  <button type="button" onClick={close} className="-mr-2 h-11 shrink-0 px-2 font-medium text-accent">
                    Cancel
                  </button>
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
 * nothing else of the shell is waiting its turn (the home-screen steps, What's new, the extra layer, first-run
 * onboarding's hints), stays until the person's first touch anywhere, and never comes back.
 */
function useHint(pathname: string, searchOpen: boolean): { up: boolean; end: () => void } {
  const coarse = useCoarsePointer();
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
