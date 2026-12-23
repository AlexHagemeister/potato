// Notifications on a person's phone (issue 369). The rules, here in core so
// the app and the future AI connection get the same answers (CLAUDE.md
// architecture rule 3, VISION invariant 7):
//
//   - One setting per account, on until the person turns it off. It covers
//     every device they have. A device also needs the browser's own
//     permission, which only a tap on that device can give (the app's side:
//     src/app/(app)/_notifications).
//   - A device belongs to the account that last signed in on it. The same
//     device under another account moves to that one. Signing out takes it
//     off. An account keeps its newest MAX_DEVICES.
//   - Whoever would be told decides: nothing is sent to an account without
//     the `notifications` flag, or with the setting off, whoever did the
//     thing.
//   - One person can cause another at most one notification of a kind in
//     REPEAT_HOURS, so sending, cancelling, and sending a friend request
//     again rings once.
//   - Telling is never part of the doing: notify never throws and never
//     fails the action it is about. A message a push service refuses is not
//     sent again. The request itself still waits on the Friends tab.
//   - A device its push service says is gone is deleted.
//
// Which actions are worth a notification is the acting feature's rule (for
// friend requests: friends/friends.ts, friendEvent; for titles two people
// share: titles.ts, which queues them and sends through `deliver`).
//
// createNotifications binds the rules to a store and a sender. The app binds
// the real ones in index.ts. Tests bind their own.
import type { PushSender, PushSubscriptionKeys } from "../push";
import { fail, ok, validateUserId, type Result } from "../result";
import { messageFor, payloadFor, readEndpoint, readSubscription, type NotificationActor, type NotificationEvent, type NotificationMessage } from "./rule";
import { safeError } from "./safe-error";

/** The most devices one account keeps. A new one past it takes the oldest one's place. */
export const MAX_DEVICES = 10;
/** How long until one person can cause another the same kind of notification again. */
export const REPEAT_HOURS = 24;

export interface NotificationSettings {
  enabled: boolean;
}

export interface NotificationStore {
  /** The setting, or null when no user has this id. An account that never touched it is on. */
  readEnabled(userId: string): Promise<boolean | null>;
  writeEnabled(userId: string, enabled: boolean): Promise<"saved" | "unknown_user">;
  /** Saves the device under the user, taking it from any other account, and drops the user's oldest past `max`. */
  saveDevice(userId: string, device: PushSubscriptionKeys, max: number): Promise<"saved" | "unknown_user">;
  /** Deletes the device if it is the user's. */
  removeDevice(userId: string, endpoint: string): Promise<void>;
  /** Deletes a device its push service says is gone. Only the subscription that was tried, never one renewed since. */
  dropDevice(device: PushSubscriptionKeys): Promise<void>;
  /**
   * Claims the event, in one statement: records it and returns who did it and the devices to tell. Null when there is
   * nobody to tell (the setting is off, or no devices), the actor has no username, or the same event was claimed
   * less than `repeatHours` ago. Nothing is recorded then.
   */
  claim(event: NotificationEvent, repeatHours: number): Promise<{ actor: NotificationActor; devices: PushSubscriptionKeys[] } | null>;
}

export interface Notifications {
  /** Errors: `feature_off`, `unknown_user`. */
  getNotificationSettings(userId: unknown): Promise<Result<NotificationSettings>>;
  /** Turns every notification on or off for the account. Errors: `feature_off`, `invalid_notifications`, `unknown_user`. */
  setNotificationsEnabled(userId: unknown, enabled: unknown): Promise<Result<NotificationSettings>>;
  /** Adds the device to the account. `subscription` is the browser's. Errors: `feature_off`, `invalid_device`, `unknown_user`. */
  saveDevice(userId: unknown, subscription: unknown): Promise<Result<null>>;
  /** Takes the device off the account, by its endpoint. Fine when it is not on it. Works with the flag off. Errors: `invalid_device`. */
  removeDevice(userId: unknown, endpoint: unknown): Promise<Result<null>>;
  /** Tells a person's devices about an event, if the rules allow. Never throws. */
  notify(event: NotificationEvent): Promise<void>;
  /** Sends a message to a person's devices, if their flag is on, and drops the ones that are gone. The caller has checked the setting. */
  deliver(to: string, devices: readonly PushSubscriptionKeys[], message: NotificationMessage, tag?: string): Promise<void>;
}

export function createNotifications(deps: {
  store: NotificationStore;
  sender: PushSender;
  requireOn: (userId: unknown) => Promise<Result<null>>;
  /** The app's own address, which a tapped notification opens. Null: not set up, so nothing is sent. */
  origin: () => string | null;
}): Notifications {
  const { store, sender, requireOn, origin } = deps;

  async function getNotificationSettings(userId: unknown): Promise<Result<NotificationSettings>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const allowed = await requireOn(u.value);
    if (!allowed.ok) return allowed;
    const enabled = await store.readEnabled(u.value);
    return enabled === null ? fail({ code: "unknown_user" }) : ok({ enabled });
  }

  async function setNotificationsEnabled(userId: unknown, enabled: unknown): Promise<Result<NotificationSettings>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const allowed = await requireOn(u.value);
    if (!allowed.ok) return allowed;
    if (typeof enabled !== "boolean") return fail({ code: "invalid_notifications" });
    if ((await store.writeEnabled(u.value, enabled)) === "unknown_user") return fail({ code: "unknown_user" });
    return ok({ enabled });
  }

  async function saveDevice(userId: unknown, subscription: unknown): Promise<Result<null>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const allowed = await requireOn(u.value);
    if (!allowed.ok) return allowed;
    const device = readSubscription(subscription);
    if (device === null) return fail({ code: "invalid_device" });
    return (await store.saveDevice(u.value, device, MAX_DEVICES)) === "unknown_user" ? fail({ code: "unknown_user" }) : ok(null);
  }

  async function removeDevice(userId: unknown, endpoint: unknown): Promise<Result<null>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const address = readEndpoint(endpoint);
    if (address === null) return fail({ code: "invalid_device" });
    await store.removeDevice(u.value, address);
    return ok(null);
  }

  async function send(devices: readonly PushSubscriptionKeys[], payload: string): Promise<void> {
    await Promise.all(
      devices.map(async (device) => {
        if ((await sender.send(device, payload)) === "gone") await store.dropDevice(device);
      }),
    );
  }

  async function deliver(to: string, devices: readonly PushSubscriptionKeys[], message: NotificationMessage, tag?: string): Promise<void> {
    const home = origin();
    if (home === null || devices.length === 0 || !(await requireOn(to)).ok) return;
    await send(devices, payloadFor(message, tag, home));
  }

  async function notify(event: NotificationEvent): Promise<void> {
    try {
      const home = origin();
      if (home === null || event.to === event.from) return;
      if (!(await requireOn(event.to)).ok) return;
      const claimed = await store.claim(event, REPEAT_HOURS);
      if (claimed === null) return;
      await send(claimed.devices, payloadFor(messageFor(event.kind, claimed.actor), `${event.kind}:${claimed.actor.username}`, home));
    } catch (error) {
      console.error(`notifications: could not tell about a ${event.kind}:`, safeError(error));
    }
  }

  return { getNotificationSettings, setNotificationsEnabled, saveDevice, removeDevice, notify, deliver };
}
