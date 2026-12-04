import type { ReactNode } from "react";
import type { PosterArt } from "./copy";

// Drawn posters for the landing's invented titles (copy.ts DEALT_TITLES), from the prototype Alex approved: duotone
// art in the page's ink and gold, so every example on the page sits in one palette. Pure SVG, so the page ships no
// poster image and makes no network call. Nothing here is anyone's artwork. No gradients or ids, so any number of
// copies can share a page.

const INK = "#0e0d0b";
const GOLD = "#f5c451";
const DEEP = "#3a2c12";
const MID = "#8a6a2c";

const ART: Record<PosterArt, ReactNode> = {
  // A sun setting into the sea behind a ridge, its light on the water.
  saltlight: (
    <>
      <rect width="200" height="300" fill={INK} />
      <circle cx="100" cy="150" r="46" fill={GOLD} />
      <rect y="150" width="200" height="150" fill={INK} />
      <path d="M0 150 L40 118 L78 142 L118 106 L160 140 L200 120 L200 150 Z" fill={DEEP} />
      <g fill={GOLD} opacity="0.75">
        <rect x="64" y="172" width="72" height="3" rx="1.5" />
        <rect x="78" y="186" width="44" height="3" rx="1.5" opacity="0.7" />
        <rect x="88" y="199" width="24" height="3" rx="1.5" opacity="0.5" />
      </g>
    </>
  ),
  // Furrows running to the horizon under a low sun.
  "long-field": (
    <>
      <rect width="200" height="300" fill={INK} />
      <rect width="200" height="128" fill={DEEP} />
      <circle cx="150" cy="70" r="16" fill={GOLD} opacity="0.9" />
      <g stroke={GOLD} strokeWidth="2" opacity="0.7">
        {Array.from({ length: 14 }, (_, i) => (
          <line key={i} x1={100 + (i - 6.5) * 4} y1="128" x2={100 + (i - 6.5) * 30} y2="300" />
        ))}
      </g>
    </>
  ),
  // A lit ferry on dark water under stars.
  "night-ferry": (
    <>
      <rect width="200" height="300" fill={INK} />
      <g fill={GOLD}>
        {Array.from({ length: 18 }, (_, i) => (
          <circle key={i} cx={(i * 53) % 200} cy={((i * 37) % 120) + 10} r={i % 3 ? 0.9 : 1.6} opacity="0.7" />
        ))}
      </g>
      <path d="M40 190 L160 190 L148 206 L52 206 Z" fill={MID} />
      <rect x="70" y="170" width="56" height="20" fill={DEEP} />
      <g fill={GOLD}>
        <rect x="76" y="176" width="8" height="6" />
        <rect x="92" y="176" width="8" height="6" />
        <rect x="108" y="176" width="8" height="6" />
      </g>
      <g stroke={GOLD} strokeWidth="2" opacity="0.4">
        <line x1="60" y1="220" x2="140" y2="220" />
        <line x1="78" y1="232" x2="122" y2="232" />
      </g>
    </>
  ),
};

/**
 * One drawn poster, 2:3, filling its box. `width` and `height` are for the link preview image
 * (src/app/opengraph-image.tsx), whose renderer sizes an svg only by its attributes.
 */
export function DrawnPoster({ art, className, width, height }: { art: PosterArt; className?: string; width?: number; height?: number }) {
  return (
    <svg viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" aria-hidden className={className} width={width} height={height}>
      {ART[art]}
    </svg>
  );
}
