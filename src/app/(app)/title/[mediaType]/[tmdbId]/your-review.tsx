// The user's own review on a Seen title's card (issue 228): the whole text, readable without opening the editor.
// Presentation only. The title screen passes the review the card currently shows, so a saved edit, an Undo, and
// Remove rating all show here at once.

/** Whether there is review text to show. Core stores no review as null; text that is only spaces counts as none too. */
export function hasReview(review: string | null | undefined): review is string {
  return typeof review === "string" && review.trim() !== "";
}

/**
 * "Your review" and the full text, with its line breaks kept. A long word or link wraps inside the card instead of
 * widening it. Nothing at all without a review, so a rating alone leaves no empty box. It carries its own top margin,
 * so the card's slot stays empty when there is nothing to show.
 */
export function YourReview({ review }: { review: string | null | undefined }) {
  if (!hasReview(review)) return null;
  return (
    <section aria-labelledby="your-review" data-slot="your-review" className="mt-4 rounded-xl bg-surface px-3 py-3">
      <h3 id="your-review" className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
        Your review
      </h3>
      <p className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{review}</p>
    </section>
  );
}
