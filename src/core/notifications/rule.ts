// What a notification says, and which device subscriptions the app takes
// (issue 369). Pure: no database, no push service. notifications.ts has the
// rules for who gets one.
import { isPushEndpoint, type PushSubscriptionKeys } from "../push";

/** What happened. Every one is something a person did, told to someone they share it with. */
export type NotificationKind =
  /** `from` sent `to` a friend request. */
  | "friend_request"
  /** `from` said yes to `to`'s friend request. */
  | "friend_accepted";

export interface NotificationEvent {
  kind: NotificationKind;
  /** The account that is told. */
  to: string;
  /** The account that did it. */
  from: string;
}

/** The person who did it, as the one who is told may see them. */
export interface NotificationActor {
  username: string;
  name: string;
}

/** A notification's words, and the screen a tap on it opens (a path inside the app). */
export interface NotificationMessage {
  title: string;
  body?: string;
  path: string;
}

export function messageFor(kind: NotificationKind, actor: NotificationActor): NotificationMessage {
  switch (kind) {
    case "friend_request":
      return { title: `${actor.name} sent you a friend request`, path: "/friends" };
    case "friend_accepted":
      return { title: `${actor.name} accepted your friend request`, path: `/friends/${actor.username}` };
  }
}

/**
 * The message as sent. The shape is Declarative Web Push's, which newer iPhones show by themselves
 * (https://webkit.org/blog/16535/meet-declarative-web-push/). Every other browser hands it to public/sw.js, which
 * reads the same fields. `navigate` has to be a whole URL. `tag` makes a repeat of one event take the first one's
 * place on the screen. Without one, each message stands on its own.
 */
export function payloadFor(message: NotificationMessage, tag: string | undefined, origin: string): string {
  return JSON.stringify({
    web_push: 8030,
    notification: { title: message.title, body: message.body, navigate: new URL(message.path, origin).href, tag },
  });
}

const ENDPOINT_MAX_LENGTH = 1024;
/** URL-safe base64. The p256dh key is 65 bytes and the auth secret 16. */
const P256DH = /^[A-Za-z0-9_-]{87}=?$/;
const AUTH = /^[A-Za-z0-9_-]{22}(?:==)?$/;

/** An endpoint from client input, or null when it is not a push service's address. */
export function readEndpoint(input: unknown): string | null {
  return typeof input === "string" && input.length <= ENDPOINT_MAX_LENGTH && isPushEndpoint(input) ? input : null;
}

/** A subscription from client input, in the form PushSubscription.toJSON() gives, or null when it is not one. */
export function readSubscription(input: unknown): PushSubscriptionKeys | null {
  if (typeof input !== "object" || input === null) return null;
  const { endpoint: rawEndpoint, keys } = input as Record<string, unknown>;
  const endpoint = readEndpoint(rawEndpoint);
  if (endpoint === null || typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== "string" || !P256DH.test(p256dh)) return null;
  if (typeof auth !== "string" || !AUTH.test(auth)) return null;
  return { endpoint, p256dh, auth };
}
