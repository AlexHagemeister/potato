import { ImageResponse } from "next/og";
import { CHOICES, DEALT_TITLES, TAGLINE } from "./(app)/_landing/copy";
import { DrawnPoster } from "./(app)/_landing/posters";

// The link preview image (Open Graph; twitter-image.tsx reuses it). Drawn in
// code at build time from the landing page's words, colors and drawn poster:
// the landing's deck, with Saltlight face up on two card backs, in the page's
// ink and gold. No TMDB or IMDb data, no network call. ImageResponse lays out
// with flexbox only, so every box with more than one child sets display: flex.

export const alt = `Potato. ${TAGLINE}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const BG = "#0b0b0c";
const FG = "#ededed";
const RAISED = "#1f1f22";
const HAIRLINE = "#2a2a2e";
const ACCENT = "#f5c451";

const CARD_W = 290;
const CARD_H = 435;

// The headline breaks after its comma, as the page's balanced text does, so "review." never sits alone.
const comma = TAGLINE.indexOf(", ");
const HEADLINE = comma < 0 ? [TAGLINE] : [TAGLINE.slice(0, comma + 1), TAGLINE.slice(comma + 2)];

/** A card back as the loading card draws it: a dark face, a hairline edge, and an inset gold frame. */
function Back({ x, y, turn }: { x: number; y: number; turn: number }) {
  return (
    <div
      style={{
        display: "flex",
        position: "absolute",
        top: y,
        left: x,
        width: CARD_W,
        height: CARD_H,
        padding: 13,
        borderRadius: 20,
        background: "linear-gradient(165deg, #26262b 0%, #1a1a1e 55%, #141417 100%)",
        border: "1.5px solid rgba(255, 255, 255, 0.08)",
        transform: `rotate(${turn}deg)`,
      }}
    >
      <div style={{ display: "flex", flex: 1, borderRadius: 11, border: "1.5px solid rgba(245, 196, 81, 0.22)" }} />
    </div>
  );
}

export default function Image() {
  const title = DEALT_TITLES[0];
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 96px",
          background: BG,
          color: FG,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", width: 640 }}>
          <div style={{ fontSize: 112, fontWeight: 700, letterSpacing: -3, lineHeight: 1 }}>Potato</div>
          <div style={{ display: "flex", flexDirection: "column", marginTop: 28, fontSize: 50, fontWeight: 700, lineHeight: 1.15, letterSpacing: -1 }}>
            {HEADLINE.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
          <div style={{ display: "flex", marginTop: 44, gap: 14 }}>
            {CHOICES.map((c) => (
              <div
                key={c.kind}
                style={{
                  display: "flex",
                  padding: "12px 22px",
                  borderRadius: 999,
                  background: c.kind === "watchlist" ? "#2a2414" : RAISED,
                  border: c.kind === "watchlist" ? "2px solid rgba(245, 196, 81, 0.55)" : `2px solid ${HAIRLINE}`,
                  color: c.kind === "watchlist" ? ACCENT : FG,
                  fontSize: 28,
                  fontWeight: 600,
                }}
              >
                {c.label}
              </div>
            ))}
          </div>
        </div>

        {/* The deck: two card backs behind Saltlight, face up, as on the page. */}
        <div style={{ display: "flex", position: "relative", width: CARD_W + 40, height: CARD_H + 40 }}>
          <Back x={30} y={6} turn={6} />
          <Back x={16} y={12} turn={3} />
          <div
            style={{
              display: "flex",
              position: "absolute",
              top: 20,
              left: 0,
              width: CARD_W,
              height: CARD_H,
              borderRadius: 20,
              overflow: "hidden",
              background: "#111",
              border: "1.5px solid rgba(255, 255, 255, 0.08)",
            }}
          >
            <DrawnPoster art={title.art} width={CARD_W} height={CARD_H} />
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 0,
                padding: "70px 22px 22px",
                background: "linear-gradient(180deg, rgba(8, 8, 9, 0) 0%, rgba(8, 8, 9, 0.92) 55%)",
              }}
            >
              <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: -0.5 }}>{title.title}</div>
              <div style={{ display: "flex", alignItems: "center", marginTop: 4, fontSize: 20, color: "#b3b3b8" }}>
                {title.meta}
                {/* A drawn star: the image's font has no star glyph. */}
                <svg width="18" height="18" viewBox="0 0 24 24" style={{ marginLeft: 12 }}>
                  <path d="M12 1l3.1 7.3 7.9.7-6 5.2 1.8 7.8L12 17.8 5.2 22l1.8-7.8-6-5.2 7.9-.7z" fill={ACCENT} />
                </svg>
                <span style={{ marginLeft: 6, color: FG, fontWeight: 600 }}>{title.rating}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
