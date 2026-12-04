import { describe, expect, test } from "bun:test";
import {
  CAPS,
  DEAL_WINDOW,
  FOR_YOU_PARAMS,
  FRESH_LOOKUPS,
  MIN_VOTES,
  buildProfile,
  chooseVoters,
  planDiscover,
  rankForYou,
  shortlistFor,
  signalWeight,
  type ForYouInput,
  type ForYouParams,
  type PoolTitle,
  type SortedTitle,
  type TitleFacts,
} from ".";

const p: ForYouParams = { ...FOR_YOU_PARAMS };
/** No draw noise: for tests of order. */
const exact: ForYouParams = { ...p, draw: 0 };

const title = (id: number, extra: Partial<PoolTitle> = {}): PoolTitle => ({
  key: `movie:${id}`,
  mediaType: "movie",
  genreIds: [18],
  popularity: 10,
  voteAverage: 7,
  voteCount: 500,
  ...extra,
});

const facts = (extra: Partial<TitleFacts> = {}): TitleFacts => ({
  mediaType: "movie",
  genres: [18],
  directors: [],
  cast: [],
  writers: [],
  keywords: [],
  language: "en",
  countries: ["US"],
  networks: [],
  companies: [],
  collection: null,
  popularity: 10,
  voteAverage: 7,
  voteCount: 500,
  ...extra,
});

const seen = (id: number, rating: number): SortedTitle => ({ key: `movie:${id}`, status: "seen", rating });

/** A user with liked titles 1..n, each recommending its own run of 30 candidates. */
function input(extra: Partial<ForYouInput> = {}): ForYouInput {
  const sorted = [seen(1, 10), seen(2, 9), seen(3, 8)];
  const recommendations = new Map<string, PoolTitle[]>();
  sorted.forEach((s, i) => recommendations.set(s.key, Array.from({ length: 30 }, (_, j) => title(1000 + i * 100 + j, { genreIds: [j % 5] }))));
  return { sorted, facts: new Map(), recommendations, discovered: [], mediaTypes: ["movie"], ...extra };
}

describe("signals", () => {
  test("every sorted title counts, with its sign", () => {
    expect(signalWeight({ status: "seen", rating: 10 }, p)).toBe(1);
    expect(signalWeight({ status: "seen", rating: 8 }, p)).toBeGreaterThan(0);
    expect(signalWeight({ status: "seen", rating: 5 }, p)).toBe(0);
    expect(signalWeight({ status: "seen", rating: 4 }, p)).toBeLessThan(0);
    expect(signalWeight({ status: "seen", rating: 0.5 }, p)).toBeCloseTo(-1);
    expect(signalWeight({ status: "watchlist", rating: null }, p)).toBeGreaterThan(0);
    expect(signalWeight({ status: "passed", rating: null }, p)).toBeLessThan(0);
    const skip = signalWeight({ status: "skipped", rating: null }, p);
    expect(skip).toBeLessThan(0);
    expect(skip).toBeGreaterThan(signalWeight({ status: "passed", rating: null }, p));
  });

  test("a vote from a disliked title pushes against; a title only disliked titles recommend is never dealt", () => {
    const recommendations = new Map<string, PoolTitle[]>([
      ["movie:1", [title(500), title(501)]],
      ["movie:2", [title(500), title(502)]],
    ]);
    const base = { facts: new Map(), discovered: [], mediaTypes: ["movie" as const], recommendations };
    const q = { ...exact, balance: 0, quality: 0, fame: 0 };
    // Both liked: 500 is on both lists, first on each, so it leads.
    expect(rankForYou({ ...base, sorted: [seen(1, 10), seen(2, 10)] }, q, "s").order[0]).toBe("movie:500");
    // Title 2 rated 2: its vote for 500 counts against, so 501 leads, and 502 (only title 2 votes for it) is out.
    const { order } = rankForYou({ ...base, sorted: [seen(1, 10), seen(2, 2)] }, q, "s");
    expect(order).toEqual(["movie:501", "movie:500"]);
  });

  test("the profile sums signed weights and lifts values that turn up more among liked titles", () => {
    const sorted = [seen(1, 10), seen(2, 10), seen(3, 0.5), seen(4, 0.5)];
    const f = new Map<string, TitleFacts>([
      ["movie:1", facts({ genres: [18], directors: [7] })],
      ["movie:2", facts({ genres: [18], directors: [7] })],
      ["movie:3", facts({ genres: [18], directors: [9] })],
      ["movie:4", facts({ genres: [18], directors: [9] })],
    ]);
    const prof = buildProfile(sorted, f, p);
    // d9 is on the two disliked titles only (lift 1/2): its -2 grows to -4, the strongest, so it scales to -1.
    expect(prof.creator.get("d9")).toBe(-1);
    // d7 is on the two liked titles only (lift 3/2): 2 grows to 3, so 0.75 of the strongest.
    expect(prof.creator.get("d7")).toBeCloseTo(0.75);
    // Drama is on every title, liked and not: its signed sum is 0, so it carries nothing.
    expect(prof.genre.get("18") ?? 0).toBe(0);
  });
});

describe("the deal", () => {
  test("the same input and seed give the same deal; another seed a different one", () => {
    const a = rankForYou(input(), p, "seed-a").order;
    expect(rankForYou(input(), p, "seed-a").order).toEqual(a);
    const b = rankForYou(input(), p, "seed-b").order;
    expect(b).not.toEqual(a);
    expect(new Set(b)).toEqual(new Set(a));
  });

  test("never deals a sorted title, another media type, or a title under MIN_VOTES", () => {
    const sorted = [seen(1, 10), { key: "movie:1001", status: "passed" as const, rating: null }, { key: "movie:1002", status: "skipped" as const, rating: null }];
    const list = [title(1001), title(1002), title(1003), { ...title(1004), key: "tv:1004", mediaType: "tv" as const }, title(1005, { voteCount: MIN_VOTES - 1 }), title(1006)];
    const { order } = rankForYou({ sorted, facts: new Map(), recommendations: new Map([["movie:1", list]]), discovered: [], mediaTypes: ["movie"] }, p, "s");
    expect(order).toEqual(expect.arrayContaining(["movie:1003", "movie:1006"]));
    expect(order).toHaveLength(2);
  });

  test("hard caps: one per collection and at most CAPS.person per director in a window", () => {
    const list = Array.from({ length: 40 }, (_, j) => title(2000 + j, { genreIds: [j] }));
    const f = new Map<string, TitleFacts>(
      list.map((t, j) => [t.key, facts({ genres: [j], collection: j < 10 ? 77 : null, directors: j >= 10 && j < 20 ? [5] : [100 + j] })]),
    );
    const base = { sorted: [seen(1, 10)], facts: f, recommendations: new Map([["movie:1", list]]), discovered: [], mediaTypes: ["movie" as const] };
    const first = rankForYou(base, { ...exact, nearRepeat: 0 }, "s").order.slice(0, DEAL_WINDOW);
    const fromCollection = first.filter((k) => Number(k.split(":")[1]) - 2000 < 10);
    const byDirector = first.filter((k) => {
      const j = Number(k.split(":")[1]) - 2000;
      return j >= 10 && j < 20;
    });
    expect(fromCollection.length).toBe(CAPS.collection);
    expect(byDirector.length).toBe(CAPS.person);
    // Soft caps only: the list's own order leads, so the collection's titles cluster at the top.
    const soft = rankForYou(base, { ...exact, nearRepeat: 0, hardCaps: 0, quality: 0, fame: 0 }, "s").order.slice(0, DEAL_WINDOW);
    expect(soft.filter((k) => Number(k.split(":")[1]) - 2000 < 10).length).toBeGreaterThan(CAPS.collection);
  });

  test("the near-repeat penalty spreads genres", () => {
    const list = Array.from({ length: 40 }, (_, j) => title(3000 + j, { genreIds: j < 20 ? [1] : [2] }));
    const base = { sorted: [seen(1, 10)], facts: new Map(), recommendations: new Map([["movie:1", list]]), discovered: [], mediaTypes: ["movie" as const] };
    const top = (nearRepeat: number) => rankForYou(base, { ...exact, hardCaps: 0, quality: 0, fame: 0, nearRepeat }, "s").order.slice(0, 10);
    const genre2 = (keys: string[]) => keys.filter((k) => Number(k.split(":")[1]) - 3000 >= 20).length;
    expect(genre2(top(0))).toBe(0);
    expect(genre2(top(1))).toBeGreaterThanOrEqual(4);
  });
});

describe("what a deal fetches", () => {
  test("voters, discover plans and the shortlist never depend on the tuned settings", () => {
    const sorted = Array.from({ length: 30 }, (_, i) => seen(i + 1, 4 + (i % 7)));
    const f = new Map(sorted.map((s, i) => [s.key, facts({ keywords: [i % 3, 10 + (i % 4)], cast: [i % 5], directors: [i % 2], companies: [i % 3] })]));
    const plan = planDiscover(sorted, f, ["movie"]);
    expect(plan.length).toBeLessThanOrEqual(FRESH_LOOKUPS);
    expect(plan.length).toBeGreaterThan(0);
    const voters = chooseVoters(sorted).map((s) => s.key);
    const i = input();
    const shortlist = shortlistFor(i);
    // Nothing above reads FOR_YOU_PARAMS: changing the tuned values in place leaves every plan as it was.
    const saved = { ...FOR_YOU_PARAMS };
    Object.assign(FOR_YOU_PARAMS, { curve: 3, decay: 0.5, balance: 1, creator: 0, keyword: 0 });
    try {
      expect(planDiscover(sorted, f, ["movie"])).toEqual(plan);
      expect(chooseVoters(sorted).map((s) => s.key)).toEqual(voters);
      expect(shortlistFor(i)).toEqual(shortlist);
    } finally {
      Object.assign(FOR_YOU_PARAMS, saved);
    }
  });

  test("the discover budget is split by media type", () => {
    const sorted = [
      ...Array.from({ length: 10 }, (_, i) => seen(i + 1, 10)),
      ...Array.from({ length: 10 }, (_, i) => ({ key: `tv:${i + 1}`, status: "seen" as const, rating: 10 })),
    ];
    const f = new Map<string, TitleFacts>(
      sorted.map((s, i) => [s.key, facts({ mediaType: s.key.startsWith("tv") ? "tv" : "movie", keywords: [i % 4, 20 + (i % 3)], cast: [i % 3], networks: s.key.startsWith("tv") ? [i % 2] : [], directors: [i % 2] })]),
    );
    const plan = planDiscover(sorted, f, ["movie", "tv"]);
    expect(plan.length).toBe(FRESH_LOOKUPS);
    const tv = plan.filter((q) => q.kind === "credits" || q.mediaType === "tv").length;
    expect(tv).toBe(FRESH_LOOKUPS / 2);
  });

  test("a media type with few rows still gets a lookup when it has one to make", () => {
    // 30 movies (20 liked in French, 10 disliked in English, so French qualifies) and 2 series. Movies alone could
    // fill all 8 lookups, and by share the series would get none.
    const sorted = [
      ...Array.from({ length: 30 }, (_, i) => seen(i + 1, i < 20 ? 10 : 1)),
      { key: "tv:1", status: "seen" as const, rating: 10 },
      { key: "tv:2", status: "seen" as const, rating: 10 },
    ];
    const f = new Map<string, TitleFacts>(
      sorted.map((s, i) => {
        const tv = s.key.startsWith("tv");
        const movie = { keywords: [i % 4, 20 + (i % 3)], cast: [i % 3], directors: [i % 2], companies: [i % 2], language: i < 20 ? "fr" : "en" };
        return [s.key, facts(tv ? { mediaType: "tv", keywords: [500], networks: [7] } : movie)];
      }),
    );
    const plan = planDiscover(sorted, f, ["movie", "tv"]);
    expect(plan.length).toBe(FRESH_LOOKUPS);
    expect(plan.filter((q) => q.kind === "credits" || q.mediaType === "tv").length).toBeGreaterThanOrEqual(1);
  });

  test("lookups past FRESH_LOOKUPS are ignored, whoever made them", () => {
    const extra = Array.from({ length: FRESH_LOOKUPS + 1 }, (_, i) => ({
      query: { mediaType: "movie" as const, kind: "keyword" as const, id: i },
      // Only the lookup past the budget finds title 9000.
      results: i === FRESH_LOOKUPS ? [title(9000, { voteAverage: 9.5, voteCount: 50000 })] : [title(8000 + i)],
    }));
    const keys = shortlistFor(input({ discovered: extra }));
    expect(keys).not.toContain("movie:9000");
    expect(keys).toContain("movie:8000");
  });
});
