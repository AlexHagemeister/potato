import { describe, expect, test } from "bun:test";
import { fail, ok } from "../result";
import type { TitleId } from "../types";
import { createFriendsOnTitles, MAX_TITLES_PER_READ, readTitleFriends, type FriendRatingRow } from "./on-title";

const MATRIX: TitleId = { mediaType: "movie", tmdbId: 603 };
const WIRE: TitleId = { mediaType: "tv", tmdbId: 1438 };

const rating = (ref: TitleId, username: string, name: string, value: number, review: string | null = null): FriendRatingRow => ({
  ...ref,
  username,
  name,
  photo: null,
  rating: value,
  review,
});

/** The read bound to a flag that is on or off and a store that answers `rows` and records what it was asked. */
function setup(opts: { flag?: boolean; released?: boolean; rows?: FriendRatingRow[] } = {}) {
  const asked: { userId: string; refs: readonly TitleId[]; released: boolean }[] = [];
  const api = createFriendsOnTitles({
    requireFlag: async () => (opts.flag === false ? fail({ code: "feature_off" }) : ok(null)),
    isReleased: async () => opts.released ?? false,
    store: {
      async ratingsOnTitles(userId, refs, released) {
        asked.push({ userId, refs, released });
        return opts.rows ?? [];
      },
    },
  });
  return { api, asked };
}

describe("friends' ratings and reviews of titles (issue 229)", () => {
  test("with the flag off it is refused before the input is checked or the store is asked", async () => {
    const { api, asked } = setup({ flag: false });
    expect(await api.getFriendsOnTitles("me", [MATRIX])).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await api.getFriendsOnTitles("me", "not a list")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(asked).toEqual([]);
  });

  test("each title comes back with its friends: those with a review first, then by name", async () => {
    const { api, asked } = setup({
      released: true,
      rows: [
        rating(MATRIX, "zed", "Zed", 7),
        rating(MATRIX, "amy", "amy lowercase", 9),
        rating(WIRE, "amy", "amy lowercase", 10, "The best."),
        rating(MATRIX, "moss", "Moss", 6.5, "Fine.\nJust fine."),
        rating(MATRIX, "bea", "Bea", 3),
      ],
    });
    const got = await api.getFriendsOnTitles("me", [WIRE, MATRIX]);
    expect(got).toEqual({
      ok: true,
      value: [
        { ...WIRE, friends: [{ username: "amy", name: "amy lowercase", photo: null, rating: 10, review: "The best." }] },
        {
          ...MATRIX,
          friends: [
            { username: "moss", name: "Moss", photo: null, rating: 6.5, review: "Fine.\nJust fine." },
            { username: "amy", name: "amy lowercase", photo: null, rating: 9, review: null },
            { username: "bea", name: "Bea", photo: null, rating: 3, review: null },
            { username: "zed", name: "Zed", photo: null, rating: 7, review: null },
          ],
        },
      ],
    });
    // The store is asked as the reader, for exactly the titles, with whether the flag is released.
    expect(asked).toEqual([{ userId: "me", refs: [WIRE, MATRIX], released: true }]);
  });

  test("a title no friend has seen is left out, and no friends at all is an empty list", async () => {
    const some = setup({ rows: [rating(MATRIX, "amy", "Amy", 9)] });
    const got = await some.api.getFriendsOnTitles("me", [MATRIX, WIRE]);
    expect(got.ok && got.value.map((t) => t.tmdbId)).toEqual([603]);
    expect(await setup().api.getFriendsOnTitles("me", [MATRIX, WIRE])).toEqual({ ok: true, value: [] });
  });

  test("a title asked twice is read once, a row for a title not asked is dropped, and extra fields never reach the store", async () => {
    const { api, asked } = setup({ rows: [rating({ mediaType: "movie", tmdbId: 999 }, "amy", "Amy", 9)] });
    const got = await api.getFriendsOnTitles("me", [MATRIX, { ...MATRIX, userId: "someone-else" }]);
    expect(got).toEqual({ ok: true, value: [] });
    expect(asked[0]?.refs).toEqual([MATRIX]);
  });

  test("no titles asks the store nothing", async () => {
    const { api, asked } = setup();
    expect(await api.getFriendsOnTitles("me", [])).toEqual({ ok: true, value: [] });
    expect(asked).toEqual([]);
  });

  test("bad input is refused and the store is not asked: not a list, a bad title, too many, no user", async () => {
    const { api, asked } = setup();
    const tooMany = Array.from({ length: MAX_TITLES_PER_READ + 1 }, (_, i) => ({ mediaType: "movie", tmdbId: i + 1 }));
    for (const refs of [undefined, null, "movie:603", { 0: MATRIX }, [MATRIX, { mediaType: "film", tmdbId: 1 }], [{ mediaType: "movie", tmdbId: -1 }], tooMany]) {
      expect(await api.getFriendsOnTitles("me", refs)).toMatchObject({ ok: false, error: { code: "invalid_title" } });
    }
    expect(await api.getFriendsOnTitles("", [MATRIX])).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(asked).toEqual([]);
    const most = Array.from({ length: MAX_TITLES_PER_READ }, (_, i) => ({ mediaType: "movie", tmdbId: i + 1 }));
    expect((await api.getFriendsOnTitles("me", most)).ok).toBe(true);
  });
});

describe("readTitleFriends (an answer after JSON)", () => {
  const answer = [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8.5, review: null }] }];

  test("an answer as core gives it comes through, and fields it does not know are left out", () => {
    expect(readTitleFriends(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
    const more = [{ ...MATRIX, later: 1, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8.5, review: "Yes.", id: "x" }] }];
    expect(readTitleFriends(more)).toEqual([{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8.5, review: "Yes." }] }]);
    expect(readTitleFriends([])).toEqual([]);
    // A friend's photo id comes through. An answer from before photos, with no photo field, reads as no photo.
    const photo = "ab".repeat(16);
    expect(readTitleFriends([{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo, rating: 8, review: null }] }])).toEqual([
      { ...MATRIX, friends: [{ username: "amy", name: "Amy", photo, rating: 8, review: null }] },
    ]);
    expect(readTitleFriends([{ ...MATRIX, friends: [{ username: "amy", name: "Amy", rating: 8, review: null }] }])).toEqual([
      { ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8, review: null }] },
    ]);
    // A title with no friends says nothing.
    expect(readTitleFriends([{ ...MATRIX, friends: [] }])).toEqual([]);
  });

  test.each<[string, unknown]>([
    ["not a list", { titles: answer }],
    ["null", null],
    ["a title that is not one", [{ mediaType: "film", tmdbId: 1, friends: [] }]],
    ["friends not a list", [{ ...MATRIX, friends: "amy" }]],
    ["a friend with no username", [{ ...MATRIX, friends: [{ name: "Amy", rating: 8, review: null }] }]],
    ["a friend with no name", [{ ...MATRIX, friends: [{ username: "amy", rating: 8, review: null }] }]],
    ["a rating off the scale", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 11, review: null }] }]],
    ["a rating as text", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: "8", review: null }] }]],
    ["a review that is not text", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8, review: 3 }] }]],
    ["no review field", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: null, rating: 8 }] }]],
    ["a photo that is not an id", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: "x/y", rating: 8, review: null }] }]],
    ["a photo that is a number", [{ ...MATRIX, friends: [{ username: "amy", name: "Amy", photo: 7, rating: 8, review: null }] }]],
  ])("%s is no answer", (_name, value) => {
    expect(readTitleFriends(value)).toBeUndefined();
  });
});
