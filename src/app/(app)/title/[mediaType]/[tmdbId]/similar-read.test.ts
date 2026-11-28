import { afterEach, describe, expect, test } from "bun:test";
import type { SimilarTitle } from "@/core/similar/types";
import { fetchSimilar, keptOnFailure, type SimilarRead } from "./similar-read";

const title = (tmdbId: number): SimilarTitle => ({
  mediaType: "movie",
  tmdbId,
  title: `Title ${tmdbId}`,
  year: 2016,
  posterUrl: null,
  imdbRating: 7.9,
  because: [],
  reason: null,
});
const ref = { mediaType: "movie", tmdbId: 329865 } as const;
const key = "movie:329865";
const before: SimilarRead = { key, version: 3, titles: [title(1), title(2)] };

describe("keptOnFailure", () => {
  test("a failed lookup keeps the read before, the same object with its own version", () => {
    const kept = keptOnFailure(before, key, 9, null);
    expect(kept).toBe(before);
    // Its old version stays, so a title sorted since that read is still left out of the row.
    expect(kept?.version).toBe(3);
  });

  test("a failed lookup with nothing read before: nothing to show", () => {
    expect(keptOnFailure(null, key, 9, null)).toBeNull();
  });

  test("a failed lookup never shows another title's row", () => {
    expect(keptOnFailure({ ...before, key: "tv:329865" }, key, 9, null)).toBeNull();
  });

  test("an answered lookup replaces the read, empty included", () => {
    expect(keptOnFailure(before, key, 9, [title(5)])).toEqual({ key, version: 9, titles: [title(5)] });
    expect(keptOnFailure(before, key, 9, [])).toEqual({ key, version: 9, titles: [] });
  });
});

describe("fetchSimilar", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const answer = (body: unknown, status = 200) => {
    globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch;
  };

  test("no connection: null, not an empty row", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await fetchSimilar(ref, new AbortController().signal)).toBeNull();
  });

  test("the server couldn't answer (unavailable, signed out): null", async () => {
    answer({ ok: false, error: "unavailable" }, 503);
    expect(await fetchSimilar(ref, new AbortController().signal)).toBeNull();
    answer({ ok: false, error: "signed_out" }, 401);
    expect(await fetchSimilar(ref, new AbortController().signal)).toBeNull();
  });

  test("an answer: its titles, an empty row included", async () => {
    answer({ ok: true, titles: [title(1)] });
    expect(await fetchSimilar(ref, new AbortController().signal)).toEqual([title(1)]);
    answer({ ok: true, titles: [] });
    expect(await fetchSimilar(ref, new AbortController().signal)).toEqual([]);
  });

  test("asks for the title by media type and ID together", async () => {
    let asked = "";
    globalThis.fetch = (async (url: string) => {
      asked = url;
      return Response.json({ ok: true, titles: [] });
    }) as unknown as typeof fetch;
    await fetchSimilar(ref, new AbortController().signal);
    expect(asked).toBe(`/api/similar?title=${encodeURIComponent(key)}`);
  });
});
