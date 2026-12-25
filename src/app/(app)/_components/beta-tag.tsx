/**
 * The "Beta" tag beside the app's name (issue 254): Potato is still being built, and this says so. The one style for
 * it, wherever the name shows. Plain text, so a screen reader reads "Potato", "Beta". Nothing to tap or close,
 * so it wears the neutral pill a search result's status does, not the gold of things to tap.
 */
export function BetaTag() {
  return (
    <span
      data-slot="beta-tag"
      className="shrink-0 rounded-full bg-surface-raised px-2 py-0.5 text-xs font-medium whitespace-nowrap text-foreground"
    >
      Beta
    </span>
  );
}
