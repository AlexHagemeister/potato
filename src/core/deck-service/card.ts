// Builds a card from TMDB details. getDeck and getCard both build cards here,
// so a card opened from Search shows exactly what the deck shows.

import { STREAMING_MONETIZATION, streamingProviderIds } from "../tmdb/client";
import { logoUrl } from "../tmdb/images";
import type { CountryProviders, TitleDetails, TitleSummary, WatchProvider } from "../tmdb/types";
import type { Candidate, ImdbRating } from "../types";
import { JUSTWATCH_ATTRIBUTION } from "../attribution";
import { adTierMain } from "../settings/service-order";
import type { Card, CardImdb, CardProvider, CardStreaming, CardUserState, StreamingOffer, UnknownStreaming } from "./types";

type OfferKind = keyof Omit<CountryProviders, "link">;

/** TMDB's offer lists, in the order a card names them, with the card's word for each. */
const OFFER_KINDS: readonly [OfferKind, StreamingOffer][] = [
  ["flatrate", "subscription"],
  ["free", "free"],
  ["ads", "ads"],
  ["rent", "rent"],
  ["buy", "buy"],
];

/** The kinds that count as streaming: the TMDB module's list, the same one the deck's "on my services" filter and discover use. */
const STREAMING_KINDS: ReadonlySet<OfferKind> = new Set(STREAMING_MONETIZATION);

/**
 * The card's IMDb state for a title. `ratings` is the lookup result, or
 * "unavailable" when the lookup failed.
 */
export function imdbState(imdbId: string | null, ratings: ReadonlyMap<string, ImdbRating> | "unavailable"): CardImdb {
  if (imdbId === null) return { kind: "none", imdbId: null };
  if (ratings === "unavailable") return { kind: "unavailable", imdbId };
  const r = ratings.get(imdbId);
  return r ? { kind: "rated", imdbId, rating: r.rating, votes: r.votes } : { kind: "none", imdbId };
}

/**
 * Streaming info for one country, with the user's services flagged. Unknown
 * when the details carry no providers (null), never an empty known list.
 *
 * An ad tier ("Netflix Standard with Ads") folds into its main service, as in
 * the settings picker, when the main service offers the title every way the
 * tier does. The one entry is the user's when they have either. A tier that
 * offers something more stays its own entry: "Amazon Prime Video Free with
 * Ads" is free where Prime needs a subscription.
 */
export function streamingFor(
  details: Pick<TitleDetails, "providersByCountry">,
  country: string,
  userProviderIds: readonly number[],
): CardStreaming {
  if (details.providersByCountry === null) {
    const unknown: UnknownStreaming = { kind: "unknown", country, attribution: JUSTWATCH_ATTRIBUTION };
    // Old app bundles (built before issue 30, for example a home-screen app left
    // open across a deploy) read `providers` without checking `kind`, and would
    // crash on this card. An empty list keeps them working: they show their old
    // "not streaming" line. It stays out of the type, so new code can't read it.
    // Harmless to keep; safe to drop once no pre-#30 bundle can be running.
    return Object.assign(unknown, { providers: [] });
  }
  const listing = details.providersByCountry[country];
  const mine = new Set(userProviderIds);
  const byId = new Map<number, { provider: WatchProvider; offers: StreamingOffer[]; streams: boolean }>();
  for (const [kind, offer] of OFFER_KINDS) {
    const streams = STREAMING_KINDS.has(kind);
    for (const p of listing?.[kind] ?? []) {
      const entry = byId.get(p.id);
      if (!entry) byId.set(p.id, { provider: p, offers: [offer], streams });
      else if (!entry.offers.includes(offer)) {
        entry.offers.push(offer);
        entry.streams ||= streams;
        if (p.displayPriority < entry.provider.displayPriority) entry.provider = p;
      }
    }
  }
  const entries = [...byId.values()].map((e) => ({ ...e, isMine: mine.has(e.provider.id), priority: e.provider.displayPriority }));
  const mains = new Map(entries.map((e) => [e.provider, e]));
  const folded = new Set<number>();
  for (const tier of entries) {
    const found = tier.streams ? adTierMain(tier.provider.name, mains.keys()) : undefined;
    const main = found && mains.get(found)!;
    if (!main || !tier.offers.every((o) => main.offers.includes(o))) continue;
    folded.add(tier.provider.id);
    main.isMine ||= tier.isMine;
    main.priority = Math.min(main.priority, tier.priority);
  }
  const group = (p: CardProvider) => (p.streams ? (p.isMine ? 0 : 1) : 2);
  const priority = new Map(entries.map((e) => [e.provider.id, e.priority]));
  const providers = entries
    .filter((e) => !folded.has(e.provider.id))
    .map(({ provider, offers, streams, isMine }): CardProvider => ({
      id: provider.id,
      name: provider.name,
      logoUrl: logoUrl(provider.logoPath),
      offers,
      streams,
      isMine,
    }))
    .sort(
      (a, b) =>
        group(a) - group(b) ||
        priority.get(a.id)! - priority.get(b.id)! ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    );
  return {
    kind: "known",
    country,
    providers,
    onMyServices: providers.some((p) => p.streams && p.isMine),
    link: listing?.link ?? null,
    attribution: JUSTWATCH_ATTRIBUTION,
  };
}

export interface CardInput {
  details: TitleDetails;
  imdb: CardImdb;
  country: string;
  userProviderIds: readonly number[];
  userState: CardUserState | null;
}

export function buildCard({ details, imdb, country, userProviderIds, userState }: CardInput): Card {
  return {
    mediaType: details.mediaType,
    tmdbId: details.tmdbId,
    posterUrl: details.posterUrl,
    title: details.title,
    year: details.year,
    genres: details.genres.map((g) => ({ ...g })),
    runtimeMinutes: details.mediaType === "movie" ? details.runtimeMinutes : null,
    numberOfSeasons: details.mediaType === "tv" ? details.numberOfSeasons : null,
    imdb,
    synopsis: details.overview,
    streaming: streamingFor(details, country, userProviderIds),
    trailerYouTubeKey: details.trailerYouTubeKey,
    userState,
  };
}

export function toCandidate(
  s: TitleSummary,
  d: TitleDetails,
  ratingMap: ReadonlyMap<string, ImdbRating> | "unavailable",
  country: string,
): Candidate {
  const imdb = imdbState(d.imdbId, ratingMap);
  const c: Candidate = {
    mediaType: s.mediaType,
    tmdbId: s.tmdbId,
    title: s.title,
    year: s.year,
    genreIds: s.genreIds,
    popularity: s.popularity,
    tmdbVoteAverage: s.tmdbVoteAverage,
    tmdbVoteCount: s.tmdbVoteCount,
  };
  // Unknown availability (null) leaves providerIds undefined, as attachProviderIds does. "On my services" then leaves the title out.
  if (d.providersByCountry !== null) c.providerIds = streamingProviderIds(d.providersByCountry[country]);
  if (imdb.kind === "rated") c.imdb = { rating: imdb.rating, votes: imdb.votes };
  return c;
}
