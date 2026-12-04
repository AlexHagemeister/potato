import { expect, test } from "bun:test";
import { compactRecord, type BenchTmdb, type TitleRecord } from "../tmdb";
import { prepare } from "./for-you";

// A tape holding records for some titles only, and empty recommendation lists. Nothing reaches the network.
function fakeTmdb(records: Record<string, TitleRecord | null>): BenchTmdb {
  return {
    tape: { getTitle: (key: string) => records[key], stats: { misses: 0 } },
    client: { recommendations: async () => ({ results: [] }) },
  } as unknown as BenchTmdb;
}

const record = (tmdbId: number) => compactRecord({ mediaType: "movie", tmdbId }, { title: `T${tmdbId}`, genres: [] });

test("an input title the tape lacks counts as a miss; a stored 404 (null) does not", async () => {
  const tmdb = fakeTmdb({ "movie:1": record(1), "movie:3": null });
  const user = {
    id: "u-missing",
    input: [
      { k: "movie:1", s: "seen" as const, r: 8 },
      { k: "movie:2", s: "seen" as const, r: 9 },
      { k: "movie:3", s: "seen" as const, r: 7 },
    ],
  };
  const prepared = await prepare({ tmdb, mode: "replay" }, user, { mediaTypes: ["movie"] }, false);
  expect(prepared.misses).toBe(1);
  expect([...prepared.input.facts.keys()]).toEqual(["movie:1"]);
});

test("a complete tape gives no misses", async () => {
  const tmdb = fakeTmdb({ "movie:1": record(1), "movie:2": record(2) });
  const user = { id: "u-complete", input: [{ k: "movie:1", s: "seen" as const, r: 8 }, { k: "movie:2", s: "watchlist" as const }] };
  const prepared = await prepare({ tmdb, mode: "replay" }, user, { mediaTypes: ["movie"] }, false);
  expect(prepared.misses).toBe(0);
});
