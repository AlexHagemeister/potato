// The line under the review box in the rating sheet, for an account with the `friends` flag (issue 229): said at the
// moment of writing, since friends see every review (Alex's ruling, 2026-12-02). Loaded through extra-reviews.tsx, as
// a file of its own, so an account without the flag never downloads these words.
export default function ReviewNote() {
  return (
    <p data-slot="review-note" className="mt-2 px-1 text-xs text-muted">
      Your friends can read this.
    </p>
  );
}
