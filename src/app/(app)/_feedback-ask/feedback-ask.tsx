"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { feedbackAskShows } from "@/core/feedback/ask-show";
import { viewOf, useDeck } from "../_deck/store";
import { useInstallState } from "../_install/store";
import { useNotificationsAsk } from "../_notifications/store";
import { useOnboarding } from "../_onboarding/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { useWhatsNew } from "../_whats-new/store";

type SheetProps = { onClose: () => void };

// The sheet, its form and its words: a file of its own, fetched only on a page load where the ask is due.
const loadSheet = () => import("./feedback-ask-sheet");

/** waiting: not yet its moment. claiming: asking the server whether this ask counts. claimed: it does, and comes up at the next moment it may. */
type Phase = "waiting" | "claiming" | "claimed" | "up" | "done";

/**
 * The weekly ask for feedback (issue 317). core/feedback/ask.ts has the rules for who is asked and how often, and
 * core/feedback/ask-show.ts for when, within an app start, it comes on screen: one layer at a time, and only on
 * Discover between cards, never over a sort under way or another sheet or menu.
 *
 * `due` is the server's answer for the first render of the shell on this page load, kept for the whole load (the
 * layout gives this a key per user): the ask is recorded the moment it may show, so a later answer is false, and a
 * refresh must not take the sheet down while someone is typing. Since that answer can be days old (a home-screen app
 * left open, a second tab), the ask is claimed from the server first (POST /api/feedback/asked) and shows only if the
 * claim counts. Once up, it stays until it is closed or sent.
 *
 * The sheet's file is fetched as soon as the ask is due, and the ask may come up only once it is here, so the moment
 * it is decided is the moment it paints: no network wait in which a sort could start underneath it. If the file can't
 * be fetched, nothing shows and nothing is recorded, and the ask comes up on a later start.
 */
export function FeedbackAsk({ due, userId }: { due: boolean; userId: string }) {
  const [wanted] = useState(due);
  const [phase, setPhase] = useState<Phase>("waiting");
  const [Sheet, setSheet] = useState<ComponentType<SheetProps> | null>(null);
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const gate = useLayerGate();
  const onboarding = useOnboarding();
  const notificationsAsk = useNotificationsAsk();
  const deck = useDeck();
  const pathname = usePathname();
  const otherOpen = useOtherOpen(wanted && phase !== "up" && phase !== "done");

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    loadSheet()
      .then((module) => {
        if (live) setSheet(() => module.default);
      })
      .catch((error: unknown) => console.error("a part of the screen could not load:", error));
    return () => {
      live = false;
    };
  }, [wanted]);

  const may =
    wanted &&
    Sheet !== null &&
    feedbackAskShows({
      clear:
        install.checked &&
        !install.open &&
        whatsNew.notes.length === 0 &&
        !layerPending(gate) &&
        // The hints run only on a device mid-way through first-run onboarding, which the ask's rules keep clear of
        // almost always: an account is asked only once it is no longer new.
        onboarding.progress === null &&
        // Not on a start that asks for notifications: one ask a start, and this one comes again.
        notificationsAsk === "idle" &&
        // Any other sheet or menu (Filters, the deck's mode), the same test the pull to search makes.
        !otherOpen,
      onDiscover: pathname === "/",
      cardOnScreen: deck.userId === userId && viewOf(deck).kind === "card",
      sorting: deck.sheetOpen || deck.undoing,
    });
  // The first moment it may, it asks the server to count it. Only a yes brings it up: another page or device may have
  // asked within the week since this page's start. Once claimed, it comes up during render, not in an effect, so it
  // is on screen in the same paint as the moment it may, which is checked again after the claim's round trip.
  if (may && phase === "waiting") setPhase("claiming");
  if (may && phase === "claimed") setPhase("up");

  const claimed = useRef(false);
  useEffect(() => {
    // Once per page: a second claim would answer "not this week" and bury the ask the first one won.
    if (phase !== "claiming" || claimed.current) return;
    claimed.current = true;
    // No cleanup: the answer must land even if this effect re-runs (React's dev double run), or the ask would stay
    // claimed and never show. A set after the shell has gone is a no-op.
    // keepalive: the record still goes out if the app is closed right away.
    fetch("/api/feedback/asked", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", keepalive: true })
      .then((response) => response.json() as Promise<unknown>)
      .catch(() => null)
      .then((answer) => {
        const counts = typeof answer === "object" && answer !== null && (answer as { counts?: unknown }).counts === true;
        setPhase(counts ? "claimed" : "done");
      });
  }, [phase]);

  if (phase !== "up" || Sheet === null) return null;
  return <Sheet onClose={() => setPhase("done")} />;
}

/** A sheet (filters, sort, rating, What's new, the home-screen steps) or a menu (the deck's mode) is open. */
function somethingOpen(): boolean {
  return document.querySelector('[aria-modal="true"], [role="menu"]') !== null;
}

/** Whether another sheet or menu is open, kept up to date while `watching`. */
function useOtherOpen(watching: boolean): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!watching) return;
    const check = () => setOpen(somethingOpen());
    check();
    const watch = new MutationObserver(check);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-modal", "role"] });
    return () => watch.disconnect();
  }, [watching]);
  return watching && open;
}
