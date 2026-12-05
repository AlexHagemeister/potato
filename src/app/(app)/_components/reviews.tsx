// The reviews section at the very bottom of a card's screen, below the card and, on a title's screen, the "You
// might also like" row (issue 228; Alex's ruling on PR 233: reviews go at the bottom, below everything else, so other
// people's reviews of the same title sit together with yours). It holds the user's own review, the whole text,
// readable without opening the editor, with the user's own stars above it the way a friend's box shows theirs (issue
// 329), and below it whatever `more` adds: friends' ratings and reviews (issue 229), for an account that has them.
// Presentation only. The title screen passes the rating and review it currently shows, so a saved edit, an Undo, and
// Remove rating all show here at once.
import type { ReactNode } from "react";
import { Stars } from "./stars";

/** Whether there is review text to show. Core stores no review as null; text that is only spaces counts as none too. */
export function hasReview(review: string | null | undefined): review is string {
  return typeof review === "string" && review.trim() !== "";
}

/**
 * "Reviews", then "Your review", your stars when `rating` is set, and the full text, with its line breaks kept, then
 * `more`. A long word or link wraps inside its box instead of widening the page. Nothing at all without a review and
 * without `more`: no heading and no empty box, so a rating alone adds nothing to the screen.
 *
 * `more` is other people's boxes (each an <article>), which load after the screen is up and are often none. This
 * section can't know ahead of time whether any will come, so with `more` it is always rendered, and CSS hides it,
 * heading included, while it holds no box.
 */
export function Reviews({
  yours,
  rating,
  more,
}: {
  yours: string | null | undefined;
  rating?: number | null;
  more?: ReactNode;
}) {
  const mine = hasReview(yours);
  if (!mine && !more) return null;
  return (
    <section
      data-slot="reviews"
      aria-labelledby="reviews-heading"
      className="mt-8 flex flex-col gap-3 pb-4 [&:not(:has(article))]:hidden"
    >
      <h2 id="reviews-heading" className="text-lg font-semibold">
        Reviews
      </h2>
      {mine && (
        <article aria-labelledby="your-review" data-slot="your-review" className="rounded-xl bg-surface px-3 py-3">
          <h3 id="your-review" className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
            Your review
          </h3>
          {rating != null && <Stars rating={rating} />}
          <p className={`${rating != null ? "mt-2.5 " : ""}leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]`}>
            {yours}
          </p>
        </article>
      )}
      {more}
    </section>
  );
}
