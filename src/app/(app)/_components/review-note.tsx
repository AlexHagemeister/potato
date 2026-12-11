// The line under the review box in the rating sheet (issue 229): said at the moment of writing, since friends see
// every review (Alex's ruling, 2026-12-02).
export function ReviewNote() {
  return (
    <p data-slot="review-note" className="mt-2 px-1 text-xs text-muted">
      Your friends can read this.
    </p>
  );
}
