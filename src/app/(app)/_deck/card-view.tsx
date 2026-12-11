"use client";

import { useState } from "react";
import type { Card, CardImdb, CardProvider, StreamingOffer } from "@/core/deck-service/types";
import { imdbTitleUrl } from "@/core/imdb/url";
import { formatTitleKey } from "@/core/title-id";
import { Trailer } from "./trailer";

// One card, top to bottom in VISION's order: poster; title, year, and type;
// genres and runtime or seasons; the IMDb rating; the synopsis; the
// trailer; where to stream it. Presentation only: every field comes from core.

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function countryName(code: string): string {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function formatRuntime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function lengthLine(card: Card): string | null {
  if (card.mediaType === "movie") return card.runtimeMinutes ? formatRuntime(card.runtimeMinutes) : null;
  if (!card.numberOfSeasons) return null;
  return `${card.numberOfSeasons} ${card.numberOfSeasons === 1 ? "season" : "seasons"}`;
}

const OFFER_WORDS: Record<StreamingOffer, string> = {
  subscription: "Subscription",
  free: "Free",
  ads: "Free with ads",
  rent: "Rent",
  buy: "Buy",
};

/**
 * The words for a provider's offers. The card's shape check lets an offer
 * name this client doesn't know through, so an older client keeps the card
 * when a newer server adds one (PR 146). Such a name has no words, so it is
 * left out rather than shown as an empty slot between separators (issue 159).
 */
export function offerWords(offers: readonly string[]): string[] {
  return offers.flatMap((o) => (Object.hasOwn(OFFER_WORDS, o) ? [OFFER_WORDS[o as StreamingOffer]] : []));
}

/** What a screen reader says for the rating when it is a link. */
function imdbLinkLabel(imdb: CardImdb): string {
  if (imdb.kind === "rated") return `IMDb rating ${imdb.rating.toFixed(1)}, ${compact.format(imdb.votes)} votes. Open on IMDb`;
  if (imdb.kind === "none") return "No IMDb rating. Open on IMDb";
  return "IMDb rating not available right now. Open on IMDb";
}

/**
 * The IMDb rating, large (VISION invariant 5). "Not loaded" is a neutral dash,
 * never "no rating". With an IMDb ID, in any of the three states, the badge
 * and rating are one link to the title's IMDb page (issue 123). Without an ID
 * they stay plain text.
 */
function ImdbRating({ imdb }: { imdb: CardImdb }) {
  const url = imdbTitleUrl(imdb.imdbId);
  const content = (
    <>
      <span className="rounded-md bg-accent px-1.5 py-0.5 text-sm font-black tracking-tight text-black">IMDb</span>
      {imdb.kind === "rated" && (
        <p className="flex items-baseline gap-2">
          <span className="text-3xl font-bold tabular-nums">{imdb.rating.toFixed(1)}</span>
          <span className="text-sm text-muted">{compact.format(imdb.votes)} votes</span>
        </p>
      )}
      {imdb.kind === "none" && <p className="text-lg text-muted">No rating</p>}
      {imdb.kind === "unavailable" && (
        <p className="text-3xl font-bold text-muted" aria-label="IMDb rating not available right now">
          –
        </p>
      )}
    </>
  );

  if (!url) {
    return (
      <div className="flex items-center gap-3" data-imdb={imdb.kind}>
        {content}
      </div>
    );
  }
  // The ::after pad grows the tap target to 44px or more in every state
  // without moving the layout. A new tab leaves the card where it was.
  return (
    <div className="flex" data-imdb={imdb.kind}>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={imdbLinkLabel(imdb)}
        className="relative flex items-center gap-3 rounded-md after:absolute after:-inset-2 after:content-[''] active:opacity-60"
      >
        {content}
      </a>
    </div>
  );
}

function ProviderLogo({ provider }: { provider: CardProvider }) {
  return provider.logoUrl ? (
    // eslint-disable-next-line @next/next/no-img-element -- TMDB serves logos at fixed sizes
    <img src={provider.logoUrl} alt="" width={28} height={28} loading="lazy" className="size-7 shrink-0 rounded-md" />
  ) : (
    <span aria-hidden className="size-7 shrink-0 rounded-md bg-surface-raised" />
  );
}

/** Chips shown before "+N more": the user's own services always, then others up to this many in all. */
export const STREAM_CHIPS_SHOWN = 3;
/** Rent-or-buy logos shown before "+N more". */
export const RENT_OR_BUY_SHOWN = 5;

/** The streaming chips to show folded: every one of the user's services, then others up to the cap. */
export function foldedStreams<T extends { isMine: boolean }>(streams: readonly T[]): T[] {
  const room = Math.max(0, STREAM_CHIPS_SHOWN - streams.filter((p) => p.isMine).length);
  let others = 0;
  return streams.filter((p) => p.isMine || others++ < room);
}

function MoreChip({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex h-9 items-center rounded-full bg-surface px-3 text-sm text-muted active:opacity-60"
      >
        +{count} more
      </button>
    </li>
  );
}

/**
 * Where to stream it in the user's country, the user's own services first and
 * marked. When availability is unknown (the lookup failed), it says so rather
 * than "not streaming" (issue 30).
 */
function Streaming({ streaming }: { streaming: Card["streaming"] }) {
  const [expanded, setExpanded] = useState(false);
  const providers = streaming.kind === "known" ? streaming.providers : [];
  const streams = providers.filter((p) => p.streams);
  const rentOrBuy = providers.filter((p) => !p.streams);
  const country = countryName(streaming.country);
  const shownStreams = expanded ? streams : foldedStreams(streams);
  const shownRentOrBuy = expanded ? rentOrBuy : rentOrBuy.slice(0, RENT_OR_BUY_SHOWN);
  const expand = () => setExpanded(true);

  return (
    <section aria-labelledby="where-to-watch">
      <h3 id="where-to-watch" className="mb-3 text-xs font-semibold tracking-wide text-muted uppercase">
        Where to watch in {country}
      </h3>
      {streaming.kind === "unknown" && (
        <p className="text-muted" data-availability="unknown">
          Streaming info isn&apos;t available right now.
        </p>
      )}
      {streaming.kind === "known" && providers.length === 0 && (
        <p className="text-muted">Not streaming in {country} right now.</p>
      )}

      {/* Compact chips, so the list takes little height (Alex, 2026-12-04).
          The user's own services lead and carry the accent ring. */}
      {streams.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {shownStreams.map((p) => {
            const words = offerWords(p.offers);
            return (
            <li
              key={p.id}
              data-mine={p.isMine || undefined}
              className={`flex max-w-full items-center gap-2 rounded-full py-1 pr-3 pl-1 text-sm ${p.isMine ? "bg-accent/15 ring-1 ring-accent/60" : "bg-surface"}`}
            >
              <ProviderLogo provider={p} />
              <span className="truncate font-medium">{p.name}</span>
              {words.length > 0 && <span className="shrink-0 text-xs text-muted">{words.join(" · ")}</span>}
              {p.isMine && <span className="sr-only">Your service</span>}
            </li>
            );
          })}
          {shownStreams.length < streams.length && <MoreChip count={streams.length - shownStreams.length} onClick={expand} />}
        </ul>
      )}

      {rentOrBuy.length > 0 && (
        <div className={`flex items-center gap-2 ${streams.length > 0 ? "mt-3" : ""}`}>
          <p className="shrink-0 text-sm text-muted">Rent or buy</p>
          <ul className="flex flex-wrap gap-1.5">
            {shownRentOrBuy.map((p) => (
              <li key={p.id} title={p.name}>
                <ProviderLogo provider={p} />
                <span className="sr-only">{[p.name, offerWords(p.offers).join(", ")].filter(Boolean).join(": ")}</span>
              </li>
            ))}
            {shownRentOrBuy.length < rentOrBuy.length && (
              <li>
                <button type="button" onClick={expand} className="h-7 rounded-md bg-surface px-2 text-xs text-muted active:opacity-60">
                  +{rentOrBuy.length - shownRentOrBuy.length}
                  <span className="sr-only"> more to rent or buy</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}

      {/* Required next to every display of streaming data (CLAUDE.md rule 7). */}
      <p className="mt-2 text-xs text-muted">
        <a href={streaming.attribution.url} target="_blank" rel="noopener noreferrer">
          {streaming.attribution.text}
        </a>
      </p>
    </section>
  );
}

export function CardView({ card }: { card: Card }) {
  const length = lengthLine(card);
  const type = card.mediaType === "movie" ? "Movie" : "Series";

  return (
    <article aria-label={card.title} data-title-key={formatTitleKey(card)} className="pb-4">
      {/* Decorative, like every poster (issue 38): the heading right below names the title. */}
      {card.posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- TMDB serves posters at fixed sizes
        <img
          src={card.posterUrl}
          alt=""
          width={500}
          height={750}
          decoding="async"
          className="mx-auto block aspect-[2/3] h-[min(52svh,calc((var(--app-width)-2rem)*1.5))] w-auto rounded-2xl bg-surface object-cover shadow-lg"
        />
      ) : (
        <div aria-hidden className="mx-auto flex aspect-[2/3] h-[min(52svh,calc((var(--app-width)-2rem)*1.5))] items-center justify-center rounded-2xl bg-surface p-6 text-center text-xl font-semibold text-muted">
          {card.title}
        </div>
      )}

      <header className="mt-5">
        <h2 className="text-2xl leading-tight font-bold tracking-tight">{card.title}</h2>
        <p className="mt-1 text-muted">{[card.year, type].filter(Boolean).join(" · ")}</p>
      </header>

      {(card.genres.length > 0 || length) && (
        <p className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
          {card.genres.map((g) => (
            <span key={g.id} className="rounded-full bg-surface px-2.5 py-1">
              {g.name}
            </span>
          ))}
          {length && <span className="px-1 text-muted">{length}</span>}
        </p>
      )}

      <div className="mt-4">
        <ImdbRating imdb={card.imdb} />
      </div>

      {card.synopsis && <p className="mt-4 leading-relaxed text-foreground/90">{card.synopsis}</p>}

      {card.trailerYouTubeKey && (
        <section aria-label="Trailer" className="mt-6">
          <h3 className="mb-3 text-xs font-semibold tracking-wide text-muted uppercase">Trailer</h3>
          <Trailer key={card.trailerYouTubeKey} youTubeKey={card.trailerYouTubeKey} title={card.title} />
        </section>
      )}

      <div className="mt-6">
        <Streaming key={formatTitleKey(card)} streaming={card.streaming} />
      </div>
    </article>
  );
}
