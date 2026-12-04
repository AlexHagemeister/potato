import { describe, expect, test } from "bun:test";
import { signInReturnPath } from "../auth/return-path";
import { isInAppPath } from "../in-app-path";
import { fail, ok } from "../result";
import type { TitleId } from "../types";
import { titlePath, togetherMessage } from "./together-share";
import { createWatchTogether, MAX_SHARED_TITLES, type SharedTitleLookup, type SharedTitleRow } from "./together";

const MATRIX: TitleId = { mediaType: "movie", tmdbId: 603 };
const WIRE: TitleId = { mediaType: "tv", tmdbId: 1438 };
const amy = { username: "amy", name: "Amy", photo: null };
const bo = { username: "bo", name: "Bo", photo: "abc" };

function setup(opts: { flag?: boolean; released?: boolean; rows?: SharedTitleRow[]; lookup?: SharedTitleLookup } = {}) {
  const asked: { userId: string; released: boolean; limit: number }[] = [];
  const looked: (readonly TitleId[])[] = [];
  const api = createWatchTogether({
    requireFlag: async () => (opts.flag === false ? fail({ code: "feature_off" }) : ok(null)),
    isReleased: async () => opts.released ?? false,
    store: {
      async sharedWatchlist(userId, released, limit) {
        asked.push({ userId, released, limit });
        return opts.rows ?? [];
      },
    },
    lookup:
      opts.lookup ??
      (async (refs) => {
        looked.push(refs);
        return new Map([["movie:603", { title: "The Matrix", year: 1999, posterUrl: "https://img/m.jpg" }]]);
      }),
  });
  return { api, asked, looked };
}

describe("watch together (issue 285)", () => {
  test("with the flag off it is refused before the store is asked", async () => {
    const { api, asked } = setup({ flag: false });
    expect(await api.getWatchTogether("me")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(asked).toEqual([]);
  });

  test("nothing shared: an empty list, and no title lookup", async () => {
    const { api, looked } = setup();
    expect(await api.getWatchTogether("me")).toEqual({ ok: true, value: [] });
    expect(looked).toEqual([]);
  });

  test("the store's order is kept, details come from one lookup, and an unknown title still shows", async () => {
    const { api, asked, looked } = setup({
      released: true,
      rows: [
        { ...WIRE, friends: [amy, bo] },
        { ...MATRIX, friends: [bo] },
      ],
    });
    expect(await api.getWatchTogether("me")).toEqual({
      ok: true,
      value: [
        { ...WIRE, title: null, year: null, posterUrl: null, friends: [amy, bo] },
        { ...MATRIX, title: "The Matrix", year: 1999, posterUrl: "https://img/m.jpg", friends: [bo] },
      ],
    });
    expect(asked).toEqual([{ userId: "me", released: true, limit: MAX_SHARED_TITLES }]);
    expect(looked).toEqual([[WIRE, MATRIX]]);
  });

  test("a failed lookup leaves the details unknown, not the list empty", async () => {
    const { api } = setup({
      rows: [{ ...MATRIX, friends: [amy] }],
      lookup: async () => {
        throw new Error("tmdb down");
      },
    });
    const original = console.error;
    console.error = () => {};
    try {
      expect(await api.getWatchTogether("me")).toEqual({
        ok: true,
        value: [{ ...MATRIX, title: null, year: null, posterUrl: null, friends: [amy] }],
      });
    } finally {
      console.error = original;
    }
  });

  test("only username, name, and photo of a friend leave core", async () => {
    const leaky = { ...amy, id: "secret-id", email: "a@example.com" } as unknown as typeof amy;
    const { api } = setup({ rows: [{ ...MATRIX, friends: [leaky] }] });
    const got = await api.getWatchTogether("me");
    expect(got.ok && got.value[0].friends).toEqual([amy]);
  });

  test("a bad user id is refused", async () => {
    const { api, asked } = setup();
    expect((await api.getWatchTogether(42)).ok).toBe(false);
    expect(asked).toEqual([]);
  });
});

describe("the watch together message (issue 285)", () => {
  test("a title's link is its card, a place inside the app that sign-in returns to", () => {
    const path = titlePath(WIRE);
    expect(path).toBe("/title/tv/1438");
    expect(isInAppPath(path)).toBe(true);
    expect(signInReturnPath(path, "")).toBe(path);
  });
  test("the message names the title and carries the link once", () => {
    const link = "https://example.test/title/movie/603";
    const text = togetherMessage("The Matrix", link);
    expect(text).toBe("yo The Matrix is on both our lists, lets watch together! 🥔 https://example.test/title/movie/603");
    expect(text.split(link).length - 1).toBe(1);
  });
  test("with no title known, it still reads and still carries the link", () => {
    const link = "https://example.test/title/movie/603";
    expect(togetherMessage(null, link)).toBe("yo this one is on both our lists, lets watch together! 🥔 https://example.test/title/movie/603");
  });
});
