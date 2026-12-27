"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UsernameAsk } from "@/core/usernames/ask";
import { askToShow } from "@/core/usernames/ask-show";
import { useInstallState } from "../_install/store";
import { useWhatsNew } from "../_whats-new/store";
import { pickFirstUsernameAction } from "../profile/actions";
import { UsernameForm } from "../profile/username-form";
import { finishLayer } from "./layer-gate";
import { useSheetKeys } from "./sheet-keys";

/**
 * The shell's ask for a username (issue 236), loaded through
 * username-ask-layer.tsx only for an account the server says to ask
 * (core/usernames/ask.ts has the rules: who, when, and how often;
 * core/usernames/ask-show.ts has when it is on screen). Part of Friends
 * (issue 221).
 *
 * Two shapes:
 *   - "setup", for a new account: a bottom sheet with the field, as a step of
 *     first-run setup. It comes after the home-screen prompt and before the
 *     hints on the card buttons.
 *   - "reminder", for someone who had the app before: a small card over the
 *     top of the poster on Discover, which scrolls with the card. It covers
 *     neither the title, nor the IMDb rating (VISION invariant 5), nor the
 *     four buttons, and it is not modal, so cards can be sorted with it up.
 *     While the deck's Undo toast shows, in the same place, it steps aside.
 *     Its button opens the same sheet.
 *
 * Either closes with one tap, and the deck is loaded underneath throughout
 * (VISION invariant 8). One layer at a time: this waits for the home-screen
 * prompt and for What's new, and onboarding's hints wait for this (the gate).
 * On the Friends tab it stays away: that tab asks by itself.
 *
 * The moment it first shows, it tells the server, which starts the week
 * before the next reminder on every device.
 *
 * Saving never replaces a username: if the account got one meanwhile (on
 * another device), core saves nothing and the sheet closes quietly.
 */
export default function AskLayer({ initial }: { initial: unknown }) {
  const ask = initial as UsernameAsk;
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const pathname = usePathname();
  const router = useRouter();
  // The reminder's button was tapped: the sheet is up in place of the card.
  const [picking, setPicking] = useState(false);
  const frame = useCardFrame(ask.kind === "reminder");

  const shape = askToShow(ask.kind, {
    clear: install.checked && !install.open && whatsNew.notes.length === 0,
    onFriends: pathname === "/friends" || pathname.startsWith("/friends/"),
    onDiscover: pathname === "/",
    cardOnScreen: frame !== null,
    picking,
  });

  const told = useRef(false);
  useEffect(() => {
    if (shape === null || told.current) return;
    told.current = true;
    // keepalive: the record still goes out if the app is closed right away.
    void fetch("/api/username/asked", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      keepalive: true,
    }).catch(() => {});
  }, [shape]);

  if (shape === null) return null;
  if (shape === "reminder" && frame) return createPortal(<ReminderCard onPick={() => setPicking(true)} />, frame);
  return (
    <AskSheet
      suggestion={ask.suggestion}
      onDone={() => {
        finishLayer();
        // The shell and the tab underneath read again: Profile and Friends now show the name, the one just saved or
        // the one the account got elsewhere.
        router.refresh();
      }}
    />
  );
}

/**
 * The deck's frame around its card (_deck/deck.tsx), while it is on screen. It comes and goes with the card (Discover,
 * a card dealt), so it is looked up again whenever the page changes. Only for the reminder, which sits in it.
 *
 * None while the deck's Undo toast shows: it takes the same place, and a tap meant for the reminder's button would land
 * on Undo (issue 61). The reminder is not closed by that. It comes back when the toast goes.
 */
function useCardFrame(wanted: boolean): HTMLElement | null {
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const find = () =>
      setFrame(document.querySelector('[data-toast="undo"]') ? null : document.querySelector<HTMLElement>('[data-slot="card-frame"]'));
    find();
    const watch = new MutationObserver(find);
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [wanted]);
  return wanted ? frame : null;
}

/**
 * The reminder, inside the card's frame: over the top of the poster, below the deck's top row, inset from the frame's
 * sides like the deck's own rows. It scrolls with the card, so the title, the IMDb rating, and the four buttons are
 * never under it, scrolled or not.
 */
function ReminderCard({ onPick }: { onPick: () => void }) {
  return (
    <div data-slot="username-reminder" className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center px-2">
      <div
        role="status"
        className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-2xl bg-surface-raised py-2 pr-1 pl-4 shadow-[0_8px_30px_rgba(0,0,0,0.6)] ring-1 ring-hairline"
      >
        <p className="min-w-0 flex-1 text-sm leading-snug">Friends can&rsquo;t find a nameless spud.</p>
        <button type="button" onClick={onPick} className="h-9 shrink-0 rounded-full bg-accent/15 px-3.5 text-sm font-semibold text-accent">
          Pick a username
        </button>
        <button
          type="button"
          onClick={finishLayer}
          aria-label="Not now"
          className="flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-muted"
        >
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function AskSheet({ suggestion, onDone }: { suggestion: string | null; onDone: () => void }) {
  const sheetRef = useRef<HTMLDivElement>(null);
  // A save is out: a tap outside or Escape waits for its answer, so a refusal ("taken") is never lost behind a closed
  // sheet. "Not now" is disabled for the same time (the form).
  const busy = useRef(false);
  const close = () => {
    if (!busy.current) finishLayer();
  };
  useSheetKeys(sheetRef, close);

  return (
    // The home-screen sheet's shape: a dimmed backdrop that closes on tap, and a sheet from the bottom.
    <div data-slot="username-ask" className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]" onClick={close}>
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="username-ask-heading"
        onClick={(e) => e.stopPropagation()}
        className="sheet-in mx-auto w-full max-w-md rounded-t-3xl bg-surface px-4 pt-6 pb-[calc(env(safe-area-inset-bottom)+1rem)] outline-none"
      >
        <h2 id="username-ask-heading" className="text-center text-xl leading-tight font-bold tracking-tight">
          Every spud needs a name
        </h2>
        <p className="mt-2 mb-4 text-center text-[0.9375rem] leading-snug text-muted">
          Pick a username so friends can find you. You can change it later in Profile.
        </p>
        {/* The field is not focused for the person: with a name already in it, Save is the one tap, and the keyboard stays down. */}
        <UsernameForm
          start={suggestion ?? ""}
          suggestion={suggestion}
          // A first username only: if the account got one meanwhile, nothing is saved and the sheet just closes.
          save={pickFirstUsernameAction}
          saveLabel="Save username"
          cancelLabel="Not now"
          onCancel={finishLayer}
          onSaved={onDone}
          onBusy={(b) => {
            busy.current = b;
          }}
        />
      </div>
    </div>
  );
}
