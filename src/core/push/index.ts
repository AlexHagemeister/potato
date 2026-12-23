// Web push, the one module that reaches the push services (CLAUDE.md
// architecture rule 4): Apple's for Safari and home-screen apps, Google's for
// Chrome, Mozilla's for Firefox, Microsoft's for Edge (issue 369). Nothing
// else in the app imports web-push.
//
// Who may send: whoever holds the private half of the VAPID key pair a
// device subscribed with. Production has its own pair. Local work has another
// in .env.development.local. Previews have none on purpose (they share the
// production database), and neither do CI and the build. With no keys,
// vapidPublicKey is null, so no device is offered a subscription, and send
// answers "failed" without calling anyone.
//
// A device's address (its endpoint) comes from the browser, so the server
// would post to any URL a client made up. isPushEndpoint lets through only
// the push services' own hosts.
import { sendNotification, WebPushError } from "web-push";

/** A device's push subscription, as the browser gives it. */
export interface PushSubscriptionKeys {
  /** The device's address at its push service. A secret: whoever has it and the keys can be pushed to. */
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** gone: the device unsubscribed or the app was removed, so its subscription can be deleted. */
export type PushOutcome = "sent" | "gone" | "failed";

export interface PushSender {
  send(to: PushSubscriptionKeys, payload: string): Promise<PushOutcome>;
}

/** The push services' hosts, by exact name or by the domain they sit under. */
const HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com"];
const DOMAINS = [".push.apple.com", ".notify.windows.com"];

/** Whether a URL is an address at a push service browsers use: https, the default port, no sign-in in it. */
export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  return HOSTS.includes(url.hostname) || DOMAINS.some((domain) => url.hostname.endsWith(domain));
}

/** Three days: a phone that was off longer than that gets no old news. */
const TTL_SECONDS = 3 * 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

function vapidDetails() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  // The push service's contact for this sender: the app's own address. Apple refuses one on localhost.
  const subject = process.env.VAPID_SUBJECT;
  return publicKey && privateKey && subject ? { subject, publicKey, privateKey } : null;
}

/** The key a browser subscribes with, or null when push is not set up here. Public: the browser gets it. */
export function vapidPublicKey(): string | null {
  return vapidDetails()?.publicKey ?? null;
}

export const webPushSender: PushSender = {
  async send(to, payload) {
    const details = vapidDetails();
    if (details === null) return "failed";
    try {
      await sendNotification({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, payload, {
        vapidDetails: details,
        TTL: TTL_SECONDS,
        timeout: TIMEOUT_MS,
      });
      return "sent";
    } catch (error) {
      const status = error instanceof WebPushError ? error.statusCode : null;
      if (status === 404 || status === 410) return "gone";
      // Never the endpoint: it is the device's secret address.
      console.error("push: a send failed:", status ?? (error instanceof Error ? error.message : "unknown"), error instanceof WebPushError ? error.body.slice(0, 200) : "");
      return "failed";
    }
  },
};
