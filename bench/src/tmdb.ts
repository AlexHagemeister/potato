// The bench's TMDB access: the app's own client over the tape, plus the
// requests a later ranker needs that the app's client does not make yet
// (details with credits and keywords, and discover by person, crew, keyword,
// network, company and language). Those go through the same tape fetch and
// the same http helper (src/core/tmdb/http), and keep a compact record per
// title instead of TMDB's whole answer.

import { MemoryCacheStore } from "../../src/core/cache/cache-store";
import { createTmdbClient, type TmdbClient } from "../../src/core/tmdb/client";
import { TMDB_LANGUAGE } from "../../src/core/tmdb/constants";
import { buildPath, tmdbGet, type FetchFn, type Params } from "../../src/core/tmdb/http";
import { normalizeSummary, type RawTitle } from "../../src/core/tmdb/normalize";
import type { ResultPage, TitleSummary } from "../../src/core/tmdb/types";
import { formatTitleKey } from "../../src/core/title-id";
import type { MediaType, TitleId } from "../../src/core/types";
import { politeFetch, tapeFetch, throttle, Tape, type TapeMode } from "./tape";
import { BENCH_NOW } from "./deck";
import type { TitleInfo } from "./metrics";

export interface BenchTmdb {
  tape: Tape;
  client: TmdbClient;
  /** Through the tape: recorded in record mode, replayed offline. */
  fetch: FetchFn;
  /** Straight to TMDB on the same throttle, nothing kept (for answers the bench compacts first). Throws offline. */
  liveFetch: FetchFn;
  token: string;
}

export function openTmdb(mode: TapeMode): BenchTmdb {
  const tape = new Tape();
  tape.assertFresh();
  const token = mode === "record" ? process.env.TMDB_API_READ_TOKEN : "offline";
  if (!token) throw new Error("TMDB_API_READ_TOKEN is not set (bench:fetch reads .env.local)");
  // TMDB publishes no fixed rate limit (about 40 a second is its stated soft ceiling). The bench stays well under it.
  const limiter = throttle(25, 20);
  const fetchFn = tapeFetch(tape, mode, limiter);
  const liveFetch: FetchFn =
    mode === "record"
      ? politeFetch(limiter, () => tape.stats.rateLimited++)
      : async (input) => {
          throw new Error(`offline: no live TMDB request for ${input}`);
        };
  // A fresh in-memory cache per process: the tape is the long-lived store, so the client's TTLs never send a
  // later run back to the network. The clock is pinned so cache freshness never depends on the day.
  const client = createTmdbClient({ token, cache: new MemoryCacheStore(), fetch: fetchFn, now: () => BENCH_NOW, maxRetries: 0 });
  return { tape, client, fetch: fetchFn, liveFetch, token };
}

/** A compact record of one title: what a taste profile reads. Null in the tape when TMDB has no such title. */
export interface TitleRecord {
  mediaType: MediaType;
  tmdbId: number;
  title: string;
  year: number | null;
  genres: number[];
  collection: number | null;
  popularity: number;
  voteAverage: number;
  voteCount: number;
  language: string | null;
  countries: string[];
  /** Top-billed cast, person ids, billing order. */
  cast: number[];
  /** Directors (movie) or creators (series), person ids. */
  directors: number[];
  writers: number[];
  keywords: number[];
  /** Networks (series). */
  networks: number[];
  companies: number[];
}

const CAST_KEPT = 15;

function http(b: BenchTmdb, live = false) {
  return { token: b.token, fetch: live ? b.liveFetch : b.fetch, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now(), deadlineMs: 60_000, timeoutMs: 30_000, maxRetries: 0 };
}

/** The title's record, from the tape's title table or (record mode) TMDB. */
export async function titleRecord(b: BenchTmdb, id: TitleId, mode: TapeMode): Promise<TitleRecord | null | undefined> {
  const key = formatTitleKey(id);
  const have = b.tape.getTitle(key);
  if (have !== undefined || mode === "replay") return have as TitleRecord | null | undefined;
  const path = buildPath(`/${id.mediaType}/${id.tmdbId}`, {
    language: TMDB_LANGUAGE,
    append_to_response: id.mediaType === "movie" ? "credits,keywords" : "aggregate_credits,keywords",
  });
  // Straight to TMDB with the tape's throttle, without keeping TMDB's whole answer (credits run to hundreds of KB).
  const raw = (await tmdbGet(http(b, true), path)) as Record<string, unknown> | null;
  const rec = raw === null ? null : compactRecord(id, raw);
  b.tape.putTitle(key, rec);
  return rec;
}

type Raw = Record<string, unknown>;
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ids = (v: unknown): number[] => arr(v).flatMap((x) => (num(x.id) !== null ? [x.id as number] : []));

export function compactRecord(id: TitleId, raw: Raw): TitleRecord {
  const movie = id.mediaType === "movie";
  const credits = (movie ? raw.credits : raw.aggregate_credits) as Raw | undefined;
  const crew = arr(credits?.crew);
  const jobOf = (c: Raw): string[] =>
    typeof c.job === "string" ? [c.job] : arr(c.jobs).flatMap((j) => (typeof j.job === "string" ? [j.job] : []));
  const crewWith = (jobs: string[]) => [...new Set(crew.filter((c) => jobOf(c).some((j) => jobs.includes(j))).map((c) => c.id as number))];
  const keywordsRaw = raw.keywords as Raw | undefined;
  const date = (movie ? raw.release_date : raw.first_air_date) as string | undefined;
  return {
    mediaType: id.mediaType,
    tmdbId: id.tmdbId,
    title: String((movie ? raw.title : raw.name) ?? ""),
    year: date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null,
    genres: ids(raw.genres),
    collection: movie ? num((raw.belongs_to_collection as Raw | null)?.id) : null,
    popularity: num(raw.popularity) ?? 0,
    voteAverage: num(raw.vote_average) ?? 0,
    voteCount: num(raw.vote_count) ?? 0,
    language: typeof raw.original_language === "string" ? raw.original_language : null,
    countries: movie
      ? arr(raw.production_countries).flatMap((c) => (typeof c.iso_3166_1 === "string" ? [c.iso_3166_1] : []))
      : (Array.isArray(raw.origin_country) ? (raw.origin_country as string[]) : []),
    cast: ids(credits?.cast).slice(0, CAST_KEPT),
    directors: movie ? crewWith(["Director"]) : ids(raw.created_by),
    writers: crewWith(["Screenplay", "Writer", "Novel"]).slice(0, 10),
    keywords: ids(movie ? keywordsRaw?.keywords : keywordsRaw?.results),
    networks: movie ? [] : ids(raw.networks),
    companies: ids(raw.production_companies),
  };
}

export function infoFromRecord(r: TitleRecord | null | undefined): TitleInfo | undefined {
  if (!r) return undefined;
  return { genres: r.genres, collection: r.collection, popularity: r.popularity };
}

/** The ways TMDB discover can find titles that share something with a liked title. Movies only for people. */
export type DiscoverBy =
  | { kind: "person"; id: number }
  | { kind: "crew"; id: number }
  | { kind: "keyword"; id: number }
  | { kind: "network"; id: number }
  | { kind: "company"; id: number }
  | { kind: "language"; code: string };

/** One discover page by a shared detail, through the tape. Sorted by vote count, so the best-known titles come first. */
export async function discoverBy(b: BenchTmdb, mediaType: MediaType, by: DiscoverBy, page = 1): Promise<ResultPage<TitleSummary>> {
  const params: Params = { language: TMDB_LANGUAGE, page, include_adult: false, sort_by: "vote_count.desc" };
  if (by.kind === "person") params.with_cast = by.id;
  if (by.kind === "crew") params.with_crew = by.id;
  if (by.kind === "keyword") params.with_keywords = by.id;
  if (by.kind === "network") params.with_networks = by.id;
  if (by.kind === "company") params.with_companies = by.id;
  if (by.kind === "language") params.with_original_language = by.code;
  const raw = (await tmdbGet(http(b), buildPath(`/discover/${mediaType}`, params))) as { results?: RawTitle[]; total_pages?: number } | null;
  const results = (raw?.results ?? []).flatMap((r) => {
    const s = normalizeSummary(r, mediaType);
    return s ? [s] : [];
  });
  return { results, page, totalPages: raw?.total_pages ?? 0 };
}

/** A person's combined credits (the route to series by a person, which TV discover lacks). Through the tape. */
export async function personCredits(b: BenchTmdb, personId: number): Promise<TitleSummary[]> {
  const raw = (await tmdbGet(http(b), buildPath(`/person/${personId}/combined_credits`, { language: TMDB_LANGUAGE }))) as { cast?: RawTitle[]; crew?: RawTitle[] } | null;
  const out = new Map<string, TitleSummary>();
  for (const r of [...(raw?.cast ?? []), ...(raw?.crew ?? [])]) {
    const mt = (r as { media_type?: unknown }).media_type;
    if (mt !== "movie" && mt !== "tv") continue;
    const s = normalizeSummary(r, mt);
    if (s) out.set(formatTitleKey(s), s);
  }
  return [...out.values()];
}
