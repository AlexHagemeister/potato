import Link from "next/link";
import type { ReactNode } from "react";
// Type only: "@/core/lists" also exports the server reads, and a value import
// would put the database schema in the page's bundle.
import type { ListRow } from "@/core/lists";
import { formatTitleKey } from "@/core/title-id";
import { Poster } from "./poster";
import { Stars } from "./stars";

export const displayTitle = (row: ListRow) => row.title ?? "Title unavailable";
export const subtitleOf = (row: ListRow) => [row.year, row.mediaType === "movie" ? "Movie" : "Series"].filter(Boolean).join(" · ");

/**
 * One row of a list: the poster, the title, and what the list knows about it, linking to the title's card. Your own
 * lists pass the row's button as `children`. A friend's lists pass none, since nothing on them can be changed.
 */
export function ListRowView({
  row,
  showImdb,
  children,
}: {
  row: ListRow;
  /** The list is sorted by IMDb rating: the row shows its rating, so the order explains itself. */
  showImdb: boolean;
  children?: ReactNode;
}) {
  const title = displayTitle(row);
  return (
    <li className="flex items-center gap-3 border-b border-hairline py-3 last:border-b-0" data-title-key={formatTitleKey(row)}>
      {/* The hook for the full card: /title/[mediaType]/[tmdbId]. The card screen builder owns that route. */}
      <Link href={`/title/${row.mediaType}/${row.tmdbId}`} prefetch={false} className="flex min-w-0 flex-1 items-center gap-3">
        <Poster url={row.posterUrl} title={title} width={56} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 leading-snug font-semibold">{title}</p>
          <p className="text-sm text-muted">{subtitleOf(row)}</p>
          {showImdb && (
            <p className="text-sm text-muted" data-slot="row-imdb">
              {typeof row.imdbRating === "number" ? (
                <>
                  IMDb <span className="font-semibold text-foreground">{row.imdbRating.toFixed(1)}</span>
                </>
              ) : (
                "No IMDb rating"
              )}
            </p>
          )}
          {row.status === "seen" && row.rating !== null && (
            <p className="mt-1 flex items-center gap-1.5">
              <Stars rating={row.rating} size={14} />
            </p>
          )}
          {row.status === "seen" && row.review && <p className="mt-1 line-clamp-2 text-sm text-muted">{row.review}</p>}
        </div>
      </Link>
      {children}
    </li>
  );
}
