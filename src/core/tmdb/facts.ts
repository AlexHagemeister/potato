// What the For You ranker reads from TMDB (issue 284), written once: the app's
// client (client.ts) and the offline bench (bench/src/tmdb.ts) both build
// their requests and read the answers with these. Pure functions.
//
// - A title's facts: the people (directors or creators, top cast, writers),
//   keywords, genres, language, countries, studios and networks, collection,
//   and IMDb id. From one details request with its credits and keywords.
// - Discover by one detail value (a cast member, a crew member, a keyword, a
//   network, a company, a language), page 1, most-voted first.
// - A person's combined credits: the route to series by a person, which TV
//   discover lacks.

// Types only: the TMDB module depends on no ranker code.
import type { DiscoverQuery, TitleFacts } from "../for-you/types";
import { formatTitleKey } from "../title-id";
import type { MediaType, TitleId } from "../types";
import { TMDB_LANGUAGE } from "./constants";
import { buildPath, type Params } from "./http";
import { normalizeSummary, type RawTitle } from "./normalize";
import type { TitleSummary } from "./types";

/** A title's facts as the app keeps them: what the ranker reads, plus the IMDb id its quality term reads. */
export interface StoredFacts extends TitleFacts {
  /** "tt0133093", or null when TMDB maps the title to none. */
  imdbId: string | null;
}

/** Writers kept per title. A long-running series credits dozens. */
export const FACTS_WRITERS_MAX = 10;

/** Keywords kept per title. A few titles carry hundreds; the profile reads them all, so a cap bounds a row. */
export const FACTS_KEYWORDS_MAX = 60;

/** The details request for a title's facts: credits (aggregate credits for a series), keywords, and the IMDb id. */
export function factsPath(id: TitleId): string {
  formatTitleKey(id); // validates the pair
  const append = id.mediaType === "movie" ? "credits,keywords" : "aggregate_credits,keywords,external_ids";
  return buildPath(`/${id.mediaType}/${id.tmdbId}`, { language: TMDB_LANGUAGE, append_to_response: append });
}

type Raw = Record<string, unknown>;
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? (v.filter((x) => typeof x === "object" && x !== null) as Raw[]) : []);
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const ids = (v: unknown): number[] => [...new Set(arr(v).flatMap((x) => (posInt(x.id) ? [x.id] : [])))];
/** Top-billed cast kept in a title's facts: at least what the ranker's profile reads (for-you's PROFILE_CAST). */
export const FACTS_CAST_KEPT = 8;

/** A stable string for a discover lookup: its cache key here, and its key for the ranker and the bench. */
export function queryKey(q: DiscoverQuery): string {
  if (q.kind === "credits") return `credits:${q.person}`;
  if (q.kind === "language") return `${q.mediaType}:language:${q.code}`;
  return `${q.mediaType}:${q.kind}:${q.id}`;
}

const codes = (v: unknown[]): string[] => [...new Set(v.filter((c): c is string => typeof c === "string" && /^[A-Z]{2}$/.test(c)))];

/**
 * A title's facts from its details answer (factsPath). Movies: directors from the crew. Series: the creators.
 * Writers are the crew credited as Screenplay, Writer or Novel. Cast keeps the first `castKept` in billing order.
 */
export function compactFacts(id: TitleId, raw: Raw, castKept: number = FACTS_CAST_KEPT): StoredFacts {
  const movie = id.mediaType === "movie";
  const credits = (movie ? raw.credits : raw.aggregate_credits) as Raw | undefined;
  const crew = arr(credits?.crew);
  const jobsOf = (c: Raw): string[] =>
    typeof c.job === "string" ? [c.job] : arr(c.jobs).flatMap((j) => (typeof j.job === "string" ? [j.job] : []));
  const crewWith = (jobs: readonly string[]) => [
    ...new Set(crew.filter((c) => posInt(c.id) && jobsOf(c).some((j) => jobs.includes(j))).map((c) => c.id as number)),
  ];
  const keywordsRaw = raw.keywords as Raw | undefined;
  const collection = movie ? (raw.belongs_to_collection as Raw | null | undefined)?.id : null;
  const imdb = (movie ? raw.imdb_id : (raw.external_ids as Raw | undefined)?.imdb_id) as unknown;
  const language = typeof raw.original_language === "string" && /^[a-z]{2,3}$/.test(raw.original_language) ? raw.original_language : null;
  return {
    mediaType: id.mediaType,
    genres: ids(raw.genres),
    directors: movie ? crewWith(["Director"]) : ids(raw.created_by),
    cast: ids(credits?.cast).slice(0, castKept),
    writers: crewWith(["Screenplay", "Writer", "Novel"]).slice(0, FACTS_WRITERS_MAX),
    keywords: ids(movie ? keywordsRaw?.keywords : keywordsRaw?.results).slice(0, FACTS_KEYWORDS_MAX),
    language,
    countries: movie
      ? codes(arr(raw.production_countries).map((c) => c.iso_3166_1))
      : codes(Array.isArray(raw.origin_country) ? raw.origin_country : []),
    networks: movie ? [] : ids(raw.networks),
    companies: ids(raw.production_companies),
    collection: posInt(collection) ? collection : null,
    imdbId: typeof imdb === "string" && /^tt\d+$/.test(imdb) ? imdb : null,
  };
}

/** A discover lookup by one detail value (not a person's credits): page 1, most-voted first, so the best-known titles lead. */
export function discoverByPath(q: Exclude<DiscoverQuery, { kind: "credits" }>): string {
  formatTitleKey({ mediaType: q.mediaType, tmdbId: 1 }); // validates the media type
  const params: Params = { language: TMDB_LANGUAGE, page: 1, include_adult: false, sort_by: "vote_count.desc" };
  if (q.kind === "language") {
    if (!/^[a-z]{2,3}$/.test(q.code)) throw new Error(`Invalid language code: ${q.code}`);
    params.with_original_language = q.code;
  } else {
    if (!posInt(q.id)) throw new Error(`Invalid TMDB ID: ${q.id}`);
    const field = { cast: "with_cast", crew: "with_crew", keyword: "with_keywords", network: "with_networks", company: "with_companies" }[q.kind];
    params[field] = q.id;
  }
  return buildPath(`/discover/${q.mediaType}`, params);
}

/** The results of a discover answer, in TMDB's order. */
export function discoverResults(raw: unknown, mediaType: MediaType): TitleSummary[] {
  return ((raw as { results?: RawTitle[] } | null)?.results ?? []).flatMap((r) => {
    const s = normalizeSummary(r, mediaType);
    return s ? [s] : [];
  });
}

/** A person's combined credits request. */
export function personCreditsPath(personId: number): string {
  if (!posInt(personId)) throw new Error(`Invalid TMDB person ID: ${personId}`);
  return buildPath(`/person/${personId}/combined_credits`, { language: TMDB_LANGUAGE });
}

/** Every movie and series in a combined-credits answer, cast then crew, each once. */
export function personCreditsResults(raw: unknown): TitleSummary[] {
  const body = raw as { cast?: RawTitle[]; crew?: RawTitle[] } | null;
  const out = new Map<string, TitleSummary>();
  for (const r of [...(body?.cast ?? []), ...(body?.crew ?? [])]) {
    const mt = r.media_type;
    if (mt !== "movie" && mt !== "tv") continue;
    const s = normalizeSummary(r, mt);
    if (s && !out.has(formatTitleKey(s))) out.set(formatTitleKey(s), s);
  }
  return [...out.values()];
}
