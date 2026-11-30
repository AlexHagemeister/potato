// The reviews section at the very bottom of a title's screen, below the card and the "You might also like" row
// (issue 228; Alex's ruling on PR 233: reviews go at the bottom, below everything else, so other people's reviews
// of the same title can later sit together with yours). For now it holds one review: the user's own, the whole
// text, readable without opening the editor. Presentation only. The title screen passes the review it currently
// shows, so a saved edit, an Undo, and Remove rating all show here at once.

/** Whether there is review text to show. Core stores no review as null; text that is only spaces counts as none too. */
export function hasReview(review: string | null | undefined): review is string {
  return typeof review === "string" && review.trim() !== "";
}

/**
 * "Reviews", then "Your review" and the full text, with its line breaks kept. A long word or link wraps inside the
 * box instead of widening the page. Nothing at all without a review: no heading and no empty box, so a rating alone
 * adds nothing to the screen.
 */
export function Reviews({ yours }: { yours: string | null | undefined }) {
  if (!hasReview(yours)) return null;
  return (
    <section data-slot="reviews" aria-labelledby="reviews-heading" className="mt-8 pb-4">
      <h2 id="reviews-heading" className="mb-3 text-lg font-semibold">
        Reviews
      </h2>
      <article aria-labelledby="your-review" data-slot="your-review" className="rounded-xl bg-surface px-3 py-3">
        <h3 id="your-review" className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
          Your review
        </h3>
        <p className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{yours}</p>
      </article>
    </section>
  );
}
