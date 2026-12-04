"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * The handoff from the loading card to the card the deck delivers (DESIGN-PRINCIPLES.md, feedback and the gulf of
 * evaluation): a hard cut from the motion to the card read as a glitch, so the card arrives as the deck dealing it.
 *
 * - The motion was showing: the loading stack gathers to its centre, then fades and sinks, while the poster turns face
 *   up from where the front card back sat (a Y-flip from 90 degrees, with a slight rise), and the rest of the card fades
 *   in under it. If the poster isn't decoded yet, the stack keeps moving for up to HOLD_MS while it decodes, so the
 *   card never turns over onto a blank poster.
 * - The load was fast (still in the quiet first second): no flip and no hold, the card fades in quickly.
 * - Reduced motion: a short crossfade.
 *
 * Only the arrival after a wait changes. A card after a sort, an error, and the end states cut as before.
 *
 * The loading card stays the same element through its exit: it is rendered from a slot in the deck that outlives the
 * wait (`slotKey`), and on the handoff the slot only becomes an overlay. A remount would restart its one-second delay
 * and its loop.
 */

/** The loading card's own class names this reads (loading-card.tsx, globals.css). */
const LOADING = { shown: ".loading-delayed", stage: ".loading-stage", back: ".loading-back" } as const;
/** The poster: the first thing in the card's article (card-view.tsx), an image or its placeholder. */
const POSTER = '[data-slot="card-frame"] article > :first-child';

/** How long the stack may keep moving while the poster decodes, before the flip goes ahead anyway. */
export const HOLD_MS = 400;
/** How long each kind of handoff runs, matching its CSS in globals.css (the flip's delay plus its turn). */
const RUN_MS = { flip: 140 + 380 + 40, fade: 150 + 40, cross: 180 + 40 } as const;

type Step = "hold" | keyof typeof RUN_MS;
export type Handoff = { key: string; step: Step };

export function useDeckHandoff(stage: RefObject<HTMLDivElement | null>, loading: boolean, cardKey: string | null) {
  const [run, setRun] = useState(0);
  const [wasLoading, setWasLoading] = useState(loading);
  const [hand, setHand] = useState<Handoff | null>(null);
  // Adjusted while rendering, so the frame where the card first shows already holds the handoff.
  if (loading !== wasLoading) {
    setWasLoading(loading);
    if (loading) {
      setRun((r) => r + 1);
      setHand(null);
    } else if (cardKey) setHand({ key: cardKey, step: "hold" });
  }
  // Bound to the card it delivered: a sort during the handoff shows the next card with the usual cut.
  const active = hand && hand.key === cardKey ? hand : null;
  const step = active?.step ?? null;

  useLayoutEffect(() => {
    if (!step || !active) return;
    const root = stage.current;
    if (step !== "hold") {
      const done = setTimeout(() => setHand((h) => (h === active ? null : h)), RUN_MS[step]);
      return () => clearTimeout(done);
    }
    if (!root) return;
    const shown = root.querySelector<HTMLElement>(LOADING.shown);
    const visible = shown !== null && Number(getComputedStyle(shown).opacity) > 0.05;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!visible || reduced) {
      // Before paint, from what is on screen now (only the DOM knows whether the motion had shown): the card shows at
      // once and fades in.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHand({ key: active.key, step: visible ? "cross" : "fade" });
      return;
    }
    let cancelled = false;
    const go = () => {
      if (cancelled) return;
      flipFrom(root);
      setHand((h) => (h && h.key === active.key && h.step === "hold" ? { key: h.key, step: "flip" } : h));
    };
    const poster = root.querySelector<HTMLElement>(POSTER);
    if (!(poster instanceof HTMLImageElement) || (poster.complete && poster.naturalWidth > 0)) {
      go();
      return;
    }
    const cap = setTimeout(go, HOLD_MS);
    poster
      .decode()
      .catch(() => {})
      .then(() => {
        clearTimeout(cap);
        go();
      });
    return () => {
      cancelled = true;
      clearTimeout(cap);
    };
  }, [step, active, stage]);

  return {
    /** The loading slot is mounted while the deck waits, and through a handoff that has it on screen. */
    showLoading: loading || (step !== null && step !== "fade"),
    /** Keys the loading slot: a new wait gets a fresh loading card, a handoff keeps the one on screen. */
    slotKey: run,
    step,
    /** While the poster decodes, the card is hidden: nothing may be sorted. */
    holding: step === "hold",
  };
}

/**
 * Starts the stack's exit from wherever its loop is, and sets where the poster turns over from. Reads the backs' live
 * poses, so nothing snaps: each back eases from its pose to the centre of the stack, keeping its opacity (in Deal a back
 * can be between hands, out of sight) and its place in the stack.
 */
function flipFrom(root: HTMLElement) {
  for (const back of root.querySelectorAll<HTMLElement>(LOADING.back)) {
    const now = getComputedStyle(back);
    back.animate(
      [
        { transform: now.transform, opacity: now.opacity, zIndex: now.zIndex },
        { transform: "none", opacity: now.opacity, zIndex: now.zIndex },
      ],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
  }
  const from = root.querySelector<HTMLElement>(LOADING.stage)?.getBoundingClientRect();
  const to = root.querySelector<HTMLElement>(POSTER)?.getBoundingClientRect();
  if (!from || !to || to.width === 0) return;
  // Part of the way from the front back to the poster: the whole way is a large zoom in a short turn.
  const share = 0.6;
  const scale = 1 - share * (1 - from.width / to.width);
  const dx = share * (from.left + from.width / 2 - (to.left + to.width / 2));
  const dy = share * (from.top + from.height / 2 - (to.top + to.height / 2)) + 12;
  root.style.setProperty("--hand-s", scale.toFixed(3));
  root.style.setProperty("--hand-x", `${dx.toFixed(1)}px`);
  root.style.setProperty("--hand-y", `${dy.toFixed(1)}px`);
}
