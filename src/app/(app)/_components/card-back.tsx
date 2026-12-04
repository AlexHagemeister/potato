// The back of a card: a dark raised face, a hairline edge, an inset gold frame, and the gold film reel. One drawing
// for every place a face-down card shows: the deck's loading card (_deck/loading-card.tsx) and the signed-out
// landing's dealt deck (_landing/dealt-deck.tsx), so the app and its front door look like one thing. Its styles are
// `.card-back` in globals.css. It sets no position or size: the caller places it (both callers stretch it over a
// positioned box) and may set --card-back-radius, --card-back-frame and --card-back-reel. Static and import-free, so
// the landing can use it and stay static.

// The reel's window and sprocket holes, from the approved prototype.
const WINDOWS: [number, number][] = [
  [50.0, 25.0],
  [69.97, 39.51],
  [62.34, 62.99],
  [37.66, 62.99],
  [30.03, 39.51],
];
const SPROCKETS: [number, number][] = [
  [50.0, 39.0],
  [56.06, 42.5],
  [56.06, 49.5],
  [50.0, 53.0],
  [43.94, 49.5],
  [43.94, 42.5],
];
const COIL_RINGS = [14, 16.5, 19, 21.5, 24, 26.5, 29, 31.5];
const STRIP = "M 46 76 L 68 76 C 90 76 100 83 98 97 C 96 109 80 111 84 121";

/**
 * The gold film reel: a film coil shows through its five windows, and the strip leaves the coil and slides out from
 * under the rim. Its gradient and mask ids carry `id`, so several backs on one page don't collide: pass an id unique
 * on the page, made of letters, digits and dashes only (it goes inside `url(#...)`).
 */
function ReelMark({ id }: { id: string }) {
  const gold = `${id}-gold`;
  const coil = `${id}-coil`;
  const reel = `${id}-reel`;
  return (
    <svg viewBox="0 0 110 125" aria-hidden="true">
      <defs>
        <linearGradient id={gold} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0" stopColor="#f8dc92" />
          <stop offset="0.5" stopColor="#e2b250" />
          <stop offset="1" stopColor="#a77826" />
        </linearGradient>
        <radialGradient id={coil} cx="50%" cy="45%" r="55%">
          <stop offset="0" stopColor="#5a3f17" />
          <stop offset="1" stopColor="#3a280e" />
        </radialGradient>
        <mask id={reel}>
          <rect width="110" height="125" fill="#fff" />
          {WINDOWS.map(([cx, cy]) => (
            <circle key={`w${cx},${cy}`} cx={cx} cy={cy} r="10.5" fill="#000" />
          ))}
          {SPROCKETS.map(([cx, cy]) => (
            <circle key={`s${cx},${cy}`} cx={cx} cy={cy} r="1.5" fill="#000" />
          ))}
          <circle cx="50" cy="46" r="2.6" fill="#000" />
        </mask>
      </defs>
      <circle cx="50" cy="46" r="34" fill={`url(#${coil})`} />
      {COIL_RINGS.map((r) => (
        <circle key={r} cx="50" cy="46" r={r} fill="none" stroke="#d6a14a" strokeOpacity="0.18" strokeWidth="0.6" />
      ))}
      <g fill="none" strokeLinecap="butt" strokeLinejoin="round">
        <path d={STRIP} stroke="#6a4a1c" strokeWidth="12" />
        <path d={STRIP} stroke="#141417" strokeWidth="9.4" strokeDasharray="1.6 2.4" />
        <path d={STRIP} stroke="#7a5622" strokeWidth="5.6" />
        <path d={STRIP} stroke="#d6a14a" strokeOpacity="0.25" strokeWidth="5.6" strokeDasharray="7 1.2" />
      </g>
      <circle cx="50" cy="46" r="38" fill={`url(#${gold})`} mask={`url(#${reel})`} />
      <circle cx="50" cy="46" r="35.5" fill="none" stroke="#6e4f18" strokeOpacity="0.45" strokeWidth="1.2" />
      <circle cx="50" cy="46" r="12" fill="none" stroke="#6e4f18" strokeOpacity="0.4" strokeWidth="1" />
    </svg>
  );
}

/** A card back. `className` adds the caller's own classes (position, motion) after `card-back`. */
export function CardBack({ id, className = "" }: { id: string; className?: string }) {
  return (
    <div className={className ? `card-back ${className}` : "card-back"}>
      <ReelMark id={id} />
    </div>
  );
}
