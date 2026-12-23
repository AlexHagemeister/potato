// The app's notifications: the rules in notifications.ts, on Postgres and the
// real push services. Start at notifications.ts for the rules.
//
// This file reaches the database. Client code imports nothing from here.
import { requireFlag } from "../flags";
import { vapidPublicKey, webPushSender } from "../push";
import { createNotifications } from "./notifications";
import { postgresNotificationStore } from "./postgres";
import { getTmdb } from "../tmdb";
import { createTitleNews } from "./titles";
import { postgresTitleEventStore } from "./titles-postgres";

export { createNotifications, MAX_DEVICES, REPEAT_HOURS, type NotificationSettings, type NotificationStore } from "./notifications";
export type { NotificationEvent, NotificationKind } from "./rule";
export { worthTelling } from "./titles";
export { safeError } from "./safe-error";
export { vapidPublicKey };

const notifications = createNotifications({
  store: postgresNotificationStore,
  sender: webPushSender,
  requireOn: (userId) => requireFlag(userId, "notifications"),
  origin: () => process.env.BETTER_AUTH_URL || null,
});

/** Whether the account gets notifications. See Notifications.getNotificationSettings. */
export const getNotificationSettings = notifications.getNotificationSettings;
/** Turns them on or off for the account. See Notifications.setNotificationsEnabled. */
export const setNotificationsEnabled = notifications.setNotificationsEnabled;
/** Adds a device. See Notifications.saveDevice. */
export const saveDevice = notifications.saveDevice;
/** Takes a device off the account. See Notifications.removeDevice. */
export const removeDevice = notifications.removeDevice;
/** Tells someone about an event. Never throws. See Notifications.notify. */
export const notify = notifications.notify;

/** Tells friends about a title an account just saved, after a quiet while. Never throws. See titles.ts. */
export const tellFriendsAboutTitle = createTitleNews({
  store: postgresTitleEventStore,
  lookup: async (refs) => new Map([...(await getTmdb().lookupTitles([...refs]))].map(([key, details]) => [key, details.title])),
  deliver: notifications.deliver,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/**
 * What the app shell needs to ask this device and to keep its subscription current: the key a browser subscribes
 * with. Null when there is nothing to do: the flag or the setting is off, push is not set up here, or the read failed
 * (logged), so notifications never keep the app from opening.
 */
export async function notificationsForShell(userId: string): Promise<{ publicKey: string } | null> {
  try {
    const publicKey = vapidPublicKey();
    if (publicKey === null) return null;
    const settings = await getNotificationSettings(userId);
    return settings.ok && settings.value.enabled ? { publicKey } : null;
  } catch (error) {
    console.error("notifications: the shell's read failed:", error);
    return null;
  }
}
