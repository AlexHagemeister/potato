"use client";

// This device's side of notifications (issue 369): the browser's permission and its push subscription. Browser glue
// only. Who is told what is core's (src/core/notifications).

import { postSave } from "@/lib/post-save";
import { ASKED_KEY } from "@/core/notifications/ask-show";

export type Permission = "default" | "granted" | "denied";

/** Which subscription the server has for this device, and since when: `<user id> <ms> <endpoint>`. */
const SAVED_KEY = "potato.notifications-device.v1";
/** A saved subscription is sent again after this long, in case the server dropped it. */
const RESEND_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** The browser's answer so far, or null when it can't show notifications here (Safari outside the home screen). */
export function readPermission(): Permission | null {
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  return Notification.permission;
}

function readMark(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeMark(key: string, value: string | null): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Whether this device was asked before. Null when its storage can't keep the mark. */
export function readAsked(): boolean | null {
  if (readMark(ASKED_KEY) !== null) return true;
  const probe = `${ASKED_KEY}.probe`;
  return writeMark(probe, "1") && writeMark(probe, null) ? false : null;
}

export function markAsked() {
  writeMark(ASKED_KEY, "1");
}

/** The VAPID key as bytes: older Safari takes no string. */
function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const text = atob(publicKey.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Whether the subscription was made with this key. A browser that doesn't say is taken at yes. */
function madeWith(subscription: PushSubscription, key: Uint8Array): boolean {
  const used = subscription.options?.applicationServerKey;
  if (!used) return true;
  const bytes = new Uint8Array(used);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
}

/**
 * Gives the server this device's subscription, making one if there is none. Call it only once the browser has said
 * yes. A subscription the server already has for this user is not sent again for a week. False when it did not land.
 */
export async function syncDevice(userId: string, publicKey: string): Promise<boolean> {
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    const { pushManager } = await navigator.serviceWorker.ready;
    const key = keyBytes(publicKey);
    let subscription = await pushManager.getSubscription();
    if (subscription && !madeWith(subscription, key)) {
      // The app's key pair was replaced: messages signed with the new one never reach this subscription.
      await postSave("/api/notifications/device/remove", { endpoint: subscription.endpoint });
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const [savedUser, savedAt, savedEndpoint] = (readMark(SAVED_KEY) ?? "").split(" ");
    const fresh = Date.now() - Number(savedAt) < RESEND_AFTER_MS;
    if (savedUser === userId && savedEndpoint === subscription.endpoint && fresh) return true;
    const answer = await postSave("/api/notifications/device", { subscription: subscription.toJSON() });
    const saved = (answer as { ok?: unknown } | undefined)?.ok === true;
    if (saved) writeMark(SAVED_KEY, `${userId} ${Date.now()} ${subscription.endpoint}`);
    return saved;
  } catch (error) {
    console.error("notifications: this device could not be set up:", error);
    return false;
  }
}

/**
 * Asks the browser for permission, then sets this device up. Call it straight from a tap, with nothing awaited
 * before it: iPhone shows its question only then. `ok` is false when the person said yes but the setup failed.
 */
export async function turnOnDevice(userId: string, publicKey: string): Promise<{ permission: Permission; ok: boolean }> {
  // Asked now, wherever the tap was, so the app never asks again by itself.
  markAsked();
  const permission = await Notification.requestPermission();
  return { permission, ok: permission !== "granted" || (await syncDevice(userId, publicKey)) };
}

/** The longest a sign-out waits for this. */
const FORGET_LIMIT_MS = 3_000;

/**
 * Takes this device off the account, before a sign-out, so it stops ringing for someone who is signed out of it.
 * Ending the subscription here is enough on its own (the push service then says it is gone), and telling the server
 * covers a browser that could not end it. It goes by the subscription, not by this device's own note of it, which is
 * missing when a save landed but its answer was lost. Never throws, and never holds the sign-out up for long.
 */
export async function forgetDevice(): Promise<void> {
  if (readPermission() === null) return;
  const forget = async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      await Promise.all([postSave("/api/notifications/device/remove", { endpoint: subscription.endpoint }), subscription.unsubscribe()]);
    }
    writeMark(SAVED_KEY, null);
  };
  await Promise.race([
    forget().catch((error: unknown) => console.error("notifications: this device could not be taken off the account:", error)),
    new Promise<void>((resolve) => setTimeout(resolve, FORGET_LIMIT_MS)),
  ]);
}

/**
 * Ends a subscription another account left on this device: its session ran out with no sign-out, and someone else is
 * signed in now. For an account that gets notifications, syncDevice moves the device to it instead.
 */
export async function dropOthersDevice(userId: string): Promise<void> {
  const owner = readMark(SAVED_KEY)?.split(" ")[0];
  if (!owner || owner === userId || readPermission() === null) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
    writeMark(SAVED_KEY, null);
  } catch (error) {
    console.error("notifications: another account's device could not be dropped:", error);
  }
}
