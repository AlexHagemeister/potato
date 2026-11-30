"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { ShownNote } from "@/core/whats-new";
import { useInstallState } from "../_install/store";
import { closeWhatsNew, startWhatsNew, stopWhatsNew, useWhatsNew } from "./store";

/**
 * What's new (issue 231). It lives in the app shell and lays a bottom sheet over whatever tab is up, the way the
 * home-screen prompt does. The tab underneath mounts and loads as usual, so the deck is ready the moment the sheet
 * closes (VISION invariant 8). `notes` is the server's list for this account (core/whats-new): every note it has
 * not closed yet, as one screen.
 *
 * One layer at a time: the home-screen prompt goes first, this waits until that is closed, and first-run
 * onboarding's hints wait for this (core's hintToShow).
 */
export function WhatsNew({ userId, notes }: { userId: string; notes: readonly ShownNote[] }) {
  const state = useWhatsNew();
  const install = useInstallState();

  useEffect(() => {
    startWhatsNew(userId, notes);
    return stopWhatsNew;
    // The notes are taken once per page load (the store), so a later list from the server is not a reason to restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (state.userId !== userId || state.notes.length === 0) return null;
  if (!install.checked || install.open) return null;
  return <WhatsNewSheet notes={state.notes} />;
}

function WhatsNewSheet({ notes }: { notes: readonly ShownNote[] }) {
  const sheetRef = useRef<HTMLDivElement>(null);

  // As on the home-screen sheet: the sheet takes focus so a screen reader starts at its top, and gives it back.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheetRef.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeWhatsNew();
        return;
      }
      // The sheet is modal, so Tab stays inside it and never reaches the deck's buttons under the backdrop.
      if (e.key !== "Tab") return;
      const sheet = sheetRef.current;
      if (!sheet) return;
      const stops = Array.from(sheet.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"));
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && stops.includes(active);
      if (e.shiftKey ? !inside || active === first : !inside || active === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    // The home-screen sheet's shape: a dimmed backdrop that closes on tap, and a sheet from the bottom.
    <div data-slot="whats-new" className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60" onClick={closeWhatsNew}>
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-heading"
        onClick={(e) => e.stopPropagation()}
        className="sheet-in mx-auto flex max-h-[calc(100dvh-env(safe-area-inset-top)-2rem)] w-full max-w-md flex-col rounded-t-3xl bg-surface outline-none"
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-6">
          <h2 id="whats-new-heading" className="text-center text-xl leading-tight font-bold tracking-tight">
            What&rsquo;s new
          </h2>
          <ul className="mt-4 overflow-hidden rounded-2xl bg-surface-raised">
            {notes.map((note) => (
              <li key={note.id} data-note={note.id} className="border-b border-hairline px-4 py-3.5 last:border-b-0">
                <p className="text-[0.9375rem] leading-snug">{note.text}</p>
                {note.button && (
                  // Closing and going there is the one tap. The path is one core has checked stays inside the app.
                  <Link
                    href={note.button.path}
                    onClick={closeWhatsNew}
                    className="mt-3 inline-flex h-11 items-center rounded-full bg-accent/15 px-4 text-sm font-semibold text-accent"
                  >
                    {note.button.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>

        <div className="shrink-0 px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
          <button type="button" onClick={closeWhatsNew} className="h-14 w-full rounded-2xl bg-accent font-semibold text-black">
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
