import { DEALT_TITLES, FRIENDS_EXAMPLE } from "./copy";
import { DrawnPoster } from "./posters";

// A drawn picture of Friends, in the shape the Friends tab shows it
// (src/app/(app)/friends/together-list.tsx, and a friend's rating on a card):
// a title on your Watchlist and your friends', and one friend's rating and
// review. Made-up people, letter circles, and the deck's first drawn poster:
// no account, photo, or TMDB data. The shapes are copied rather than the
// app's Avatar and Stars used, because those read core; this page stays static.

const STAR_PATH = "M12 2.6l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z";

function Face({
  name,
  color,
  ink,
  size = 32,
  ring = false,
}: {
  name: string;
  color: string;
  ink: string;
  size?: number;
  ring?: boolean;
}) {
  return (
    <span
      style={{ width: size, height: size, backgroundColor: color, color: ink, fontSize: size * 0.45 }}
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold ${ring ? "ring-2 ring-surface" : ""}`}
    >
      {name[0]}
    </span>
  );
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="flex gap-px">
      {Array.from({ length: 10 }, (_, i) => (
        <svg key={i} viewBox="0 0 24 24" className={`size-3 ${i < rating ? "text-accent" : "text-hairline"}`}>
          <path d={STAR_PATH} fill="currentColor" />
        </svg>
      ))}
    </span>
  );
}

/** Hidden from screen readers: the FRIENDS line above it says the same in words. */
export function FriendsExample() {
  const [jules, mo] = FRIENDS_EXAMPLE.friends;
  const title = DEALT_TITLES[0];
  return (
    <div aria-hidden className="divide-y divide-hairline overflow-hidden rounded-2xl bg-background/60 ring-1 ring-hairline">
      <div className="flex items-center gap-3 p-3">
        <span className="block w-10 shrink-0 overflow-hidden rounded-md ring-1 ring-white/10">
          <DrawnPoster art={title.art} className="block aspect-[2/3] w-full" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{title.title}</span>
          <span className="block text-sm leading-snug text-muted">{FRIENDS_EXAMPLE.together}</span>
        </span>
        <span className="flex shrink-0 -space-x-2">
          <Face {...jules} ring />
          <Face {...mo} ring />
        </span>
      </div>
      <div className="flex gap-3 p-3">
        <Face {...mo} size={36} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold">{mo.name}</span>
            <Stars rating={FRIENDS_EXAMPLE.rating} />
            <span className="text-xs text-muted tabular-nums">{FRIENDS_EXAMPLE.rating} / 10</span>
          </span>
          <span className="mt-0.5 block text-sm leading-snug text-foreground/85">{FRIENDS_EXAMPLE.review}</span>
        </span>
      </div>
    </div>
  );
}
