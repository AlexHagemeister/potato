import { ChoiceIcon, choiceTone } from "./choice-icon";
import { CHOICES, EXAMPLE_CARD } from "./copy";

/**
 * A drawn poster: a dusk sky, a low sun, and two ridges over water. Pure SVG,
 * so the page ships no poster image and needs no network call. Nothing here is
 * anyone's artwork. `id` prefixes the gradients' ids, so two posters on one
 * page don't share them. `titled` false leaves off the title, for a thumbnail.
 */
export function DrawnPoster({ className = "", id = "landing", titled = true }: { className?: string; id?: string; titled?: boolean }) {
  const sky = `${id}-sky`;
  const glow = `${id}-glow`;
  const sea = `${id}-sea`;
  return (
    <svg viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" aria-hidden className={className}>
      <defs>
        <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#14163a" />
          <stop offset="0.45" stopColor="#4b2a6b" />
          <stop offset="0.78" stopColor="#c8566a" />
          <stop offset="1" stopColor="#f3a25a" />
        </linearGradient>
        <radialGradient id={glow} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#f5c451" stopOpacity="0.55" />
          <stop offset="1" stopColor="#f5c451" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={sea} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a1838" />
          <stop offset="1" stopColor="#0b0b0c" />
        </linearGradient>
      </defs>
      <rect width="200" height="300" fill={`url(#${sky})`} />
      <g fill="#fff">
        <circle cx="28" cy="34" r="1" opacity="0.8" />
        <circle cx="62" cy="18" r="0.8" opacity="0.6" />
        <circle cx="150" cy="40" r="1.1" opacity="0.7" />
        <circle cx="176" cy="22" r="0.7" opacity="0.5" />
        <circle cx="112" cy="58" r="0.8" opacity="0.5" />
        <circle cx="40" cy="80" r="0.7" opacity="0.4" />
        <circle cx="168" cy="92" r="0.8" opacity="0.4" />
      </g>
      <circle cx="100" cy="184" r="72" fill={`url(#${glow})`} />
      <circle cx="100" cy="184" r="30" fill="#f5c451" />
      <path d="M0 192 L30 170 L58 186 L84 200 L116 200 L146 178 L174 190 L200 176 L200 214 L0 214 Z" fill="#3a1f4f" />
      <path d="M0 212 L34 200 L76 210 L124 204 L164 212 L200 202 L200 222 L0 222 Z" fill="#24142f" />
      <rect y="220" width="200" height="80" fill={`url(#${sea})`} />
      <g fill="#f5c451">
        <rect x="80" y="228" width="40" height="2" rx="1" opacity="0.55" />
        <rect x="88" y="238" width="24" height="2" rx="1" opacity="0.4" />
        <rect x="94" y="248" width="12" height="2" rx="1" opacity="0.25" />
      </g>
      {titled && (
      <text
        x="100"
        y="282"
        textAnchor="middle"
        fill="#ededed"
        fontSize="13"
        fontWeight="700"
        letterSpacing="4"
        fontFamily="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
      >
        {EXAMPLE_CARD.title.toUpperCase()}
      </text>
      )}
    </svg>
  );
}

/**
 * The example card, the page's centerpiece: one card on top of the deck, with
 * two more peeking out behind it. It follows the deck's card
 * (src/app/(app)/_deck/card-view.tsx) from the poster down to the rating, then
 * one line on what real cards add. Static and not interactive.
 */
export function ExampleCard() {
  const card = EXAMPLE_CARD;
  return (
    <figure aria-label="An example card" className="relative mx-auto w-[min(14.5rem,62vw)] pt-6 md:w-[14rem]">
      {/* A soft warm light under the deck, the accent at a whisper. */}
      {/* A radial gradient rather than a filter blur, which WebKit can draw as a solid block. */}
      <div
        aria-hidden
        className="absolute inset-x-[calc(-25%-4rem)] top-[calc(20%-4rem)] bottom-[calc(10%-4rem)] bg-[radial-gradient(closest-side,var(--color-accent)_35%,transparent)] opacity-10"
      />
      {/* The deck behind the card: two cards, each a little smaller and higher. */}
      <div
        aria-hidden
        className="absolute inset-x-0 top-6 bottom-0 origin-top -translate-y-5 scale-x-[0.86] rounded-[1.5rem] bg-surface ring-1 ring-hairline"
      />
      <div
        aria-hidden
        className="absolute inset-x-0 top-6 bottom-0 origin-top -translate-y-2.5 scale-x-[0.93] rounded-[1.5rem] bg-surface-raised ring-1 ring-hairline"
      />

      <div className="relative overflow-hidden rounded-[1.5rem] bg-surface shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)] ring-1 ring-white/10">
        <div className="relative">
          <DrawnPoster className="block aspect-[2/3] w-full" />
          <span className="absolute top-3 left-3 rounded-full bg-black/55 px-2.5 py-1 text-[0.6875rem] font-semibold tracking-wide text-foreground uppercase backdrop-blur-sm">
            {card.badge}
          </span>
        </div>

        <div className="px-4 pt-3.5 pb-4">
          <p className="text-xl leading-tight font-bold tracking-tight">{card.title}</p>
          <p className="mt-0.5 text-sm text-muted">{card.meta}</p>
          <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
            {card.genres.map((g) => (
              <span key={g} className="rounded-full bg-surface-raised px-2.5 py-1">
                {g}
              </span>
            ))}
            <span className="px-1 text-muted">{card.length}</span>
          </p>
          {/* Where the real card shows the IMDb rating, styled like it
              (_deck/card-view.tsx ImdbRating), but a plain star: the score is invented. */}
          <p className="mt-3 flex items-center gap-2.5" aria-label={`Example rating ${card.rating}`}>
            <span aria-hidden className="rounded-md bg-accent px-1.5 py-0.5 text-sm leading-none font-black text-black">
              ★
            </span>
            <span aria-hidden className="text-2xl leading-none font-bold tabular-nums">
              {card.rating}
            </span>
          </p>
          <p className="mt-3 text-[0.8125rem] leading-snug text-foreground/75">{card.synopsis}</p>
        </div>
      </div>
    </figure>
  );
}

/**
 * The deck's four buttons as they look in the app (_deck/deck-buttons.tsx:
 * icon over label, Watchlist in the accent), each with its few words under
 * it. Pictures of buttons, not buttons, so sign-in stays the page's only
 * control.
 */
export function ExampleChoices() {
  // No label of its own: the section around it is already named by its heading.
  return (
    <ul className="grid grid-cols-4 gap-2">
      {CHOICES.map((c) => (
        <li key={c.kind} className="flex flex-col items-center">
          <span
            className={`flex h-14 w-full flex-col items-center justify-center gap-0.5 rounded-2xl bg-surface-raised text-xs font-medium ${choiceTone(c.kind)}`}
          >
            <ChoiceIcon kind={c.kind} />
            {c.label}
          </span>
          <span className="mt-2 px-0.5 text-center text-xs leading-snug text-pretty text-muted">{c.words}</span>
        </li>
      ))}
    </ul>
  );
}

