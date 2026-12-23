// Telling people what a friend did with a title they share (issue 369):
//
//   - added: the friend put it on their Watchlist, and it is on yours.
//   - rated: the friend marked it Seen with a rating, and it is on your
//     Watchlist, or you have rated it too.
//
// Only what friends can already see of each other (VISION, Friends): never a
// Pass, never a Skip. A rating changed later is not news.
//
// People sort many titles in one sitting, and undo some. So nothing goes out
// at once: each event waits in a queue until the friend has been quiet for
// QUIET_SECONDS: no save to any title of theirs, shared or not. Then
// everything that still holds goes to each person as one notification. What no
// longer holds (undone, moved, unfriended) is dropped. A title is told once
// per friend and event, ever.
//
// An Undo and a removed rating do not restart the quiet time: they put the old
// date back or delete the row, so nothing dated is left to see. The most that
// costs is a second notification in one sitting.
//
// Vercel's free plan runs scheduled jobs once a day, so the wait happens in
// the save's own request, after its response. While anything is waiting, every
// change the friend makes to a title waits too (a Pass, an edit, and an Undo
// included), so the last one of the sitting finds them quiet and sends for all
// of them. If a server dies meanwhile, their next change picks the rest up,
// within MAX_AGE_HOURS.
import type { PushSubscriptionKeys } from "../push";
import { formatTitleKey } from "../title-id";
import type { TitleId, TitleStatus } from "../types";
import type { NotificationActor, NotificationMessage } from "./rule";
import { safeError } from "./safe-error";

export const QUIET_SECONDS = 120;
/** An event that waited longer than this is old news and is dropped. */
export const MAX_AGE_HOURS = 24;
/** Past the quiet time by a little, so the last change itself counts as quiet even when two servers' clocks differ. */
const WAIT_MS = (QUIET_SECONDS + 5) * 1000;
/** The most titles a grouped message names. */
const NAMES_MAX = 3;

export interface TitleEvent extends TitleId {
  event: "added" | "rated";
  /** The friend's rating, for `rated`. */
  rating: number | null;
  /** The rating of the person who is told, or null when the title is on their Watchlist. */
  yours: number | null;
}

/** One person to tell, and everything to tell them. */
export interface TitleNews {
  to: string;
  devices: PushSubscriptionKeys[];
  actor: NotificationActor;
  events: TitleEvent[];
}

export interface TitleEventStore {
  /**
   * Queues what the actor's row for this title, as it is now, is worth telling their friends, and returns how many
   * people that is. A waiting event of the same title starts its wait again. One already sent is not queued.
   */
  queue(actorId: string, ref: TitleId): Promise<number>;
  /** Whether anything from this actor waits to be sent. */
  waiting(actorId: string): Promise<boolean>;
  /**
   * Takes everything waiting from this actor, once no title of theirs has changed for `quietSeconds`: marks what
   * still holds as sent and returns it by person, and deletes the rest. Two calls at once never both return an event.
   */
  take(actorId: string, quietSeconds: number, maxAgeHours: number): Promise<TitleNews[]>;
}

/** Whether a save put the title somewhere worth telling friends about. */
export function worthTelling(saved: { previous: { status: TitleStatus } | null; current: { status: TitleStatus } | null }): boolean {
  const now = saved.current?.status;
  return (now === "watchlist" || now === "seen") && saved.previous?.status !== now;
}

/** `names`: display titles by formatTitleKey. One that is missing is unknown. */
export function titlesMessage(actor: NotificationActor, events: readonly TitleEvent[], names: ReadonlyMap<string, string>): NotificationMessage {
  const nameOf = (e: TitleEvent) => names.get(formatTitleKey(e));
  if (events.length === 1) {
    const [e] = events;
    const name = nameOf(e) ?? "a title";
    const path = `/title/${e.mediaType}/${e.tmdbId}`;
    if (e.event === "added") return { title: `${actor.name} added ${name} to their Watchlist`, body: "It's on yours too.", path };
    return {
      title: `${actor.name} rated ${name} ${e.rating}/10`,
      body: e.yours === null ? "It's on your Watchlist." : `You gave it ${e.yours}/10.`,
      path,
    };
  }
  const added = events.some((e) => e.event === "added");
  const rated = events.some((e) => e.event === "rated");
  const verb = added && rated ? "added and rated" : added ? "added" : "rated";
  const known = events.map(nameOf).filter((name) => name !== undefined);
  const shown = known.slice(0, NAMES_MAX);
  const more = events.length - shown.length;
  return {
    title: `${actor.name} ${verb} ${events.length} titles on your lists`,
    body: shown.length === 0 ? undefined : `${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}`,
    path: `/friends/${actor.username}`,
  };
}

export function createTitleNews(deps: {
  store: TitleEventStore;
  /** Display titles by formatTitleKey. */
  lookup: (refs: readonly TitleId[]) => Promise<ReadonlyMap<string, string>>;
  deliver: (to: string, devices: readonly PushSubscriptionKeys[], message: NotificationMessage) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}) {
  const { store, lookup, deliver, sleep } = deps;
  /**
   * Call it after every change an account makes to a title. `saved` is the title when the change is worth telling
   * (worthTelling), else null. Resolves only after the quiet time when something is waiting, so run it where nobody
   * waits for it. Never throws.
   */
  return async function tellFriendsAboutTitle(actorId: string, saved: TitleId | null): Promise<void> {
    try {
      if (saved !== null) await store.queue(actorId, saved);
      if (!(await store.waiting(actorId))) return;
      await sleep(WAIT_MS);
      const news = await store.take(actorId, QUIET_SECONDS, MAX_AGE_HOURS);
      if (news.length === 0) return;
      const names = await lookup(news.flatMap((n) => n.events)).catch((error: unknown) => {
        console.warn("notifications: the titles could not be looked up:", safeError(error));
        return new Map<string, string>();
      });
      // One person's failure is not the next one's.
      await Promise.all(
        news.map((n) =>
          deliver(n.to, n.devices, titlesMessage(n.actor, n.events, names)).catch((error: unknown) =>
            console.error("notifications: could not tell about titles:", safeError(error)),
          ),
        ),
      );
    } catch (error) {
      console.error("notifications: could not tell friends about a title:", safeError(error));
    }
  };
}
