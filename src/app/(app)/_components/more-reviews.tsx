"use client";

import { useEffect, useSyncExternalStore } from "react";
import { formatTitleKey } from "@/core/title-id";
import type { TitleId } from "@/core/types";
import { Avatar } from "./avatar";
import { friendsOn, getServerVersion, getVersion, startOver, subscribe, want } from "./friend-ratings";
import { Stars } from "./stars";

// Friends' ratings and reviews of a title (issue 229), behind the `friends` flag: one box per friend who has the
// title on Seen, inside the Reviews section and below the user's own review (Alex's ruling on PR 233: all the reviews
// go together at the bottom). Their picture, their name, their rating, and their review when they wrote one their
// friends may read. Nothing at all when no friend rated it, while the read is on its way, and when it fails.
//
// Loaded through extra-reviews.tsx, as a file of its own, so an account without the flag never downloads it. The
// data arrives after the card (friend-ratings.ts says how and why). Core decides who is a friend and what they may
// read, on every read.

const NO_TITLES: readonly TitleId[] = [];

/**
 * `title` is the card on screen. `ahead` is the cards queued behind it, nearest first (the deck's), so one request
 * reads them together. Mounting starts the reads over: nothing read before this screen opened shows on it.
 */
export default function FriendReviews({ title, ahead = NO_TITLES }: { title: TitleId; ahead?: readonly TitleId[] }) {
  const key = formatTitleKey(title);
  // A string, so the effect below runs when the titles change and not on every render's new array.
  const aheadKeys = ahead.map(formatTitleKey).join(",");
  useSyncExternalStore(subscribe, getVersion, getServerVersion);

  useEffect(() => startOver(), []);
  useEffect(() => {
    const read = () => void want(key, aheadKeys === "" ? [] : aheadKeys.split(","));
    read();
    // Back in the foreground: a read that got old while the app was away is made again.
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [key, aheadKeys]);

  return friendsOn(key).map((friend) => (
    <article key={friend.username} data-slot="friend-review" className="rounded-xl bg-surface px-3 py-3">
      <div className="flex items-center gap-2.5">
        <Avatar name={friend.name} username={friend.username} photo={friend.photo} size={36} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold">{friend.name}</h3>
          <Stars rating={friend.rating} />
        </div>
      </div>
      {friend.review !== null && friend.review.trim() !== "" && (
        <p className="mt-2.5 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{friend.review}</p>
      )}
    </article>
  ));
}
