"use client";

import { useEffect, useState } from "react";
import { defaultAvatar } from "@/core/photos/rule";

// A person's picture (issue 223): their profile photo, or until they upload
// one, the first letter of their username on a circle whose color the
// username sets (core/photos/rule.ts), so a person looks the same on every
// screen and device. One component for every place a person shows (the
// Friends tab, a friend's lists, a shared link, friends' reviews on a card,
// your own Profile), and for a strip of small ones.
//
// Only screens for an account with the `friends` feature render it. The photo
// comes from the app's own route, which asks core whether this reader may
// see it. When that fails (the photo store is down or out of its month's
// quota, or the photo changed a moment ago), the default picture shows, and
// the photo is tried once more RETRY_MS later: a store that was down for a
// moment costs a minute of the letter, not the photo for good. One retry, so
// a photo that is really gone asks the server twice, not on a loop.

const RETRY_MS = 60_000;

export function Avatar({
  username,
  name,
  photo = null,
  size = 44,
}: {
  /** Their username. Null only for your own Profile before you pick one. */
  username: string | null;
  /** Their display name, for the letter when there is no username. */
  name: string;
  /** Their photo's id, or null for the default picture. */
  photo?: string | null;
  /** The circle's width and height, in CSS pixels. */
  size?: number;
}) {
  // The photo id that failed to load, and how many times, so a new photo gets its own tries.
  const [failed, setFailed] = useState<{ id: string; times: number; showing: boolean } | null>(null);
  useEffect(() => {
    if (!failed?.showing || failed.times > 1) return;
    const timer = setTimeout(() => setFailed({ ...failed, showing: false }), RETRY_MS);
    return () => clearTimeout(timer);
  }, [failed]);
  if (photo && !(failed?.id === photo && failed.showing)) {
    const fail = () => setFailed({ id: photo, times: failed?.id === photo ? failed.times + 1 : 1, showing: true });
    return (
      // A plain img: the photo route answers per reader from the session cookie, which the image optimizer would not send.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/api/photos/${photo}`}
        alt=""
        aria-hidden
        width={size}
        height={size}
        decoding="async"
        draggable={false}
        onError={fail}
        // An image from the server's HTML can fail before React is listening, and then onError never fires. A
        // finished image with no width failed, so it counts as one when React takes the element over.
        ref={(img) => {
          if (img?.complete && img.naturalWidth === 0) fail();
        }}
        style={{ width: size, height: size }}
        className="shrink-0 rounded-full bg-surface-raised object-cover"
      />
    );
  }
  const picture = defaultAvatar(username, name);
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, backgroundColor: picture.color, fontSize: size * 0.45 }}
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white uppercase select-none"
    >
      {picture.letter}
    </span>
  );
}
