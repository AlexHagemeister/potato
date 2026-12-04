"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { feedbackAskShows } from "@/core/feedback/ask-show";
import { viewOf, useDeck } from "../_deck/store";
import { useInstallState } from "../_install/store";
import { useOnboarding } from "../_onboarding/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { orNothing } from "../_shell/or-nothing";
import { useWhatsNew } from "../_whats-new/store";

// The sheet, its form and its words, fetched only on a page load where the ask is due and comes on screen.
const Sheet = dynamic(() => import("./feedback-ask-sheet").catch(orNothing()), { ssr: false });

type Phase = "waiting" | "up" | "done";

/**
 * The weekly ask for feedback (issue 317). core/feedback/ask.ts has the rules for who is asked and how often, and
 * core/feedback/ask-show.ts for when, within an app start, it comes on screen: one layer at a time, and only on
 * Discover between cards, never over a sort under way.
 *
 * `due` is the server's answer for the first render of the shell on this page load, kept for the whole load (the
 * layout gives this a key per user): the sheet records the ask the moment it shows, so a later answer is false, and a
 * refresh must not take the sheet down while someone is typing. Once up, it stays until it is closed or sent.
 */
export function FeedbackAsk({ due, userId }: { due: boolean; userId: string }) {
  const [wanted] = useState(due);
  const [phase, setPhase] = useState<Phase>("waiting");
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const gate = useLayerGate();
  const onboarding = useOnboarding();
  const deck = useDeck();
  const pathname = usePathname();

  const shows =
    wanted &&
    phase === "waiting" &&
    feedbackAskShows({
      clear:
        install.checked &&
        !install.open &&
        whatsNew.notes.length === 0 &&
        !layerPending(gate) &&
        // The hints run only on a device mid-way through first-run onboarding, which the ask's rules keep clear of
        // almost always: an account is asked only once it is no longer new.
        onboarding.progress === null,
      onDiscover: pathname === "/",
      cardOnScreen: deck.userId === userId && viewOf(deck).kind === "card",
      sorting: deck.sheetOpen || deck.undoing,
    });
  // Comes up during render, not in an effect, so it is on screen in the same paint as the moment it may.
  if (shows) setPhase("up");

  if (phase !== "up") return null;
  return <Sheet onClose={() => setPhase("done")} />;
}
