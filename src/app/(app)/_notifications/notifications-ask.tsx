"use client";

import { useEffect, useRef, useState } from "react";
import { askDue, askTurn } from "@/core/notifications/ask-show";
import { isStandalone, useInstallState } from "../_install/store";
import { useOnboarding } from "../_onboarding/store";
import { layerPending, useLayerGate } from "../_shell/layer-gate";
import { useSheetKeys } from "../_shell/sheet-keys";
import { useWhatsNew } from "../_whats-new/store";
import { dropOthersDevice, markAsked, readAsked, readPermission, syncDevice, turnOnDevice } from "./device";
import { setAsk, useNotificationsAsk } from "./store";

/**
 * Notifications in the app shell (issue 369). `publicKey` is null for an account that gets none.
 *
 * On a device that already said yes it keeps the server's copy of the subscription current, also when the yes comes
 * later, in the phone's Settings. On a home-screen app that was never asked it asks, once, when the app opens
 * (core/notifications/ask-show.ts has the rules). The deck loads underneath (VISION invariant 8).
 */
export function NotificationsAsk({ userId, publicKey }: { userId: string; publicKey: string | null }) {
  // Whether to ask goes by the first answer of this page load. A later one (the flag or the switch turned on while the
  // app is in use) never brings the sheet up in the middle of something: that waits for the next start.
  const [atStart] = useState(publicKey);
  const ask = useNotificationsAsk();
  const install = useInstallState();
  const whatsNew = useWhatsNew();
  const gate = useLayerGate();
  const onboarding = useOnboarding();

  useEffect(() => {
    if (publicKey === null) {
      void dropOthersDevice(userId);
      return;
    }
    let synced = false;
    const sync = () => {
      if (synced || document.visibilityState !== "visible" || readPermission() !== "granted") return;
      synced = true;
      void syncDevice(userId, publicKey).then((ok) => {
        if (!ok) synced = false;
      });
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [userId, publicKey]);

  useEffect(() => {
    if (atStart === null) return;
    if (askDue({ standalone: isStandalone(), permission: readPermission(), asked: readAsked() })) setAsk("due");
    return () => setAsk("idle");
  }, [atStart]);

  const turn = askTurn({
    installChecked: install.checked,
    layerPending: install.open || whatsNew.notes.length > 0 || layerPending(gate),
    hintsRunning: onboarding.progress !== null,
  });
  useEffect(() => {
    if (ask !== "due" || turn === "wait") return;
    if (turn === "skip") {
      setAsk("idle");
      return;
    }
    markAsked();
    setAsk("up");
  }, [ask, turn]);

  if (ask !== "up" || atStart === null) return null;
  return <AskSheet userId={userId} publicKey={atStart} />;
}

function AskSheet({ userId, publicKey }: { userId: string; publicKey: string }) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"open" | "asking" | "failed">("open");
  const close = () => setAsk("over");
  useSheetKeys(sheetRef, close);

  async function turnOn() {
    setPhase("asking");
    try {
      const { ok } = await turnOnDevice(userId, publicKey);
      if (ok) return close();
    } catch (error) {
      console.error("notifications: the browser refused to ask:", error);
    }
    setPhase("failed");
  }

  return (
    // The home-screen sheet's shape: a dimmed backdrop that closes on tap, and a sheet from the bottom.
    <div data-slot="notifications-ask" className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]" onClick={close}>
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notifications-ask-heading"
        aria-describedby="notifications-ask-note"
        onClick={(e) => e.stopPropagation()}
        className="sheet-in mx-auto w-full max-w-md rounded-t-3xl bg-surface px-4 pt-6 pb-[calc(env(safe-area-inset-bottom)+1rem)] outline-none"
      >
        <h2 id="notifications-ask-heading" className="text-center text-xl leading-tight font-bold tracking-tight">
          Get notifications
        </h2>
        <p id="notifications-ask-note" className="mt-2 mb-5 text-center text-[0.9375rem] leading-snug text-muted">
          Friend requests, and when friends add or rate titles on your lists.
        </p>
        {phase === "failed" && (
          <p role="alert" className="mb-3 text-center text-sm text-red-400">
            Couldn&rsquo;t turn them on. Try again.
          </p>
        )}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void turnOn()}
            disabled={phase === "asking"}
            className="h-14 rounded-2xl bg-accent font-semibold text-black disabled:opacity-60"
          >
            {phase === "asking" ? "Turning on…" : "Turn on"}
          </button>
          <button type="button" onClick={close} className="h-14 rounded-2xl bg-surface-raised font-semibold text-accent">
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
