"use client";

import { useState } from "react";
import { personPath, shareMessage } from "@/core/friends/share";

type Shown = { kind: "idle" } | { kind: "copied" } | { kind: "manual"; text: string };

/**
 * Share your username in a message (issue 226). On a phone it opens the system share sheet with the message, the
 * link to your page inside it. Where the browser has no share sheet (most desktop browsers), it copies the message
 * instead and says so. Part of Friends: loaded only through extra-share.tsx and the lazy person-view.tsx, so no flag-off account fetches it.
 *
 * The link goes inside the text and not also as the share's `url`: some targets (Messages among them) would then
 * show it twice. The exact words are core's (shareMessage).
 */
export default function ShareButton({ username }: { username: string }) {
  const [shown, setShown] = useState<Shown>({ kind: "idle" });

  function share() {
    const text = shareMessage(username, `${window.location.origin}${personPath(username)}`);
    setShown({ kind: "idle" });
    // Called straight from the tap, with nothing awaited first: Safari opens the sheet only from a user's tap.
    if (typeof navigator.share === "function") {
      navigator.share({ text }).catch((err: unknown) => {
        // Closing the sheet without sending is no failure.
        if (err instanceof DOMException && err.name === "AbortError") return;
        void copy(text);
      });
      return;
    }
    void copy(text);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setShown({ kind: "copied" });
    } catch {
      // No clipboard either: show the message so it can be copied by hand.
      setShown({ kind: "manual", text });
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={share}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 font-semibold text-black"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
          <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
        </svg>
        Share my username
      </button>
      <p role="status" className="mt-2 text-center text-sm text-muted empty:hidden">
        {shown.kind === "copied" ? "Copied! Paste it into a message to a friend." : ""}
      </p>
      {shown.kind === "manual" && (
        <div className="mt-2 rounded-xl bg-surface-raised p-3 text-sm">
          <p className="text-muted">Couldn&apos;t copy it. Here it is to copy yourself:</p>
          <p className="mt-1 break-words select-all">{shown.text}</p>
        </div>
      )}
    </div>
  );
}
