"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { NotificationSettings } from "@/core/notifications/notifications";
import { readPermission, syncDevice, turnOnDevice, type Permission } from "../_notifications/device";
import { useStandalone } from "../_install/store";
import { setNotificationsEnabledAction } from "./actions";
import { keepAnswer, useNewest, type Answer } from "./saved-answers";

/** This device: null when it can't show notifications here, "unknown" on the server. */
type Device = Permission | null | "unknown";

/** The permission can change in the phone's Settings while the app is away, so it is read again on the way back. */
function subscribeReturn(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/**
 * The notifications switch (issue 369): one for the account, on to begin with. The device needs the browser's
 * permission too, which only a tap on it can give. So while the account is on and this device is not, a line under the
 * switch says what is missing and, where a tap can fix it, has the button.
 */
export function NotificationsRow({ publicKey, rendered }: { publicKey: string | null; rendered: Answer<NotificationSettings> }) {
  const { userId } = rendered;
  const { enabled } = useNewest("notifications", rendered);
  // Shown as the tap asks while the save is out, and put back if it fails.
  const [shown, setShown] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The person said yes, but this device did not get set up: the button stays, to try again.
  const [setupFailed, setSetupFailed] = useState(false);
  const device = useSyncExternalStore<Device>(subscribeReturn, readPermission, () => "unknown");
  const standalone = useStandalone();
  const on = shown ?? enabled;

  // The shell sets up a device that already said yes, but it learns of the switch only when it renders, not from a save
  // here. So the row does it too. A device the server already has is not sent again.
  useEffect(() => {
    if (enabled && publicKey !== null && device === "granted") void syncDevice(userId, publicKey);
  }, [enabled, publicKey, device, userId]);

  /** Straight from the tap: iPhone shows its question only then. */
  async function turnOnHere() {
    if (publicKey === null) return;
    setAsking(true);
    setError(null);
    const done = await turnOnDevice(userId, publicKey).catch((err: unknown) => {
      console.error("notifications: the browser refused to ask:", err);
      return null;
    });
    setSetupFailed(!done?.ok);
    if (!done?.ok) setError("Couldn't turn them on for this device. Try again.");
    setAsking(false);
  }

  async function toggle() {
    if (saving) return;
    const next = !on;
    setShown(next);
    setSaving(true);
    setError(null);
    // Turning it on is the tap a device that was never asked needs.
    if (next && device === "default") void turnOnHere();
    try {
      const result = await setNotificationsEnabledAction(next);
      if (result.ok) keepAnswer("notifications", result.value);
      else setError(result.error);
    } catch {
      setError("Couldn't save. Try again.");
    }
    setShown(null);
    setSaving(false);
  }

  return (
    <section aria-labelledby="notifications-label" className="mb-8">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="notifications-label"
        aria-describedby="notifications-note"
        onClick={toggle}
        className="flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-2 text-left"
      >
        <span>
          <span id="notifications-label" className="block font-medium">Notifications</span>
          <span id="notifications-note" className="block text-sm text-muted">Friend requests, and when friends add or rate titles on your lists.</span>
        </span>
        <span aria-hidden="true" className={`relative h-8 w-13 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-surface-raised"}`}>
          <span className={`absolute top-1 h-6 w-6 rounded-full bg-white transition-[left] ${on ? "left-6" : "left-1"}`} />
        </span>
      </button>
      {on && publicKey !== null && (device === "default" || (device === "granted" && setupFailed)) && (
        <button
          type="button"
          onClick={() => void turnOnHere()}
          disabled={asking}
          className="mt-2 min-h-11 px-1 text-sm font-medium text-accent disabled:text-muted"
        >
          {asking ? "Turning on…" : "Turn on for this device"}
        </button>
      )}
      {on && device === "denied" && (
        <p className="mt-2 px-1 text-sm text-muted">Blocked on this device. Allow Potato in your device&rsquo;s notification settings.</p>
      )}
      {on && device === null && (
        <p className="mt-2 px-1 text-sm text-muted">
          {standalone ? "This device can't show them." : "On iPhone, add Potato to your Home Screen to get them."}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 px-1 text-sm text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
