import { describe, expect, test } from "bun:test";
import type { OpenDataset } from "./context";
import { rankerView, type BenchUser, type RankerUser } from "./data";
import { scoreRanker, type UserRow } from "./evaluate";
import type { MetricName } from "./metrics";
import { evaluateBar, type DatasetReport } from "./report";
import type { RankContext, Ranker } from "./rankers";

const user = (id: string): BenchUser => ({
  id,
  bucket: "10-20",
  group: "heldout",
  input: [{ k: "movie:1", s: "seen", r: 9, t: 1 }],
  targets: ["movie:2", "movie:3"],
  against: ["movie:4"],
});

describe("a ranker cannot see hidden titles", () => {
  test("rank() gets the user's id and input only, and the context carries no counts", async () => {
    const seen: { user: unknown; ctx: unknown }[] = [];
    const spy: Ranker = {
      name: "spy",
      about: "records what it is given",
      deals: 2,
      async rank(u, ctx) {
        seen.push({ user: u, ctx });
        return { dealt: ["movie:2"], inCatalogue: ["movie:2"] };
      },
    };
    const ctx = { dataset: "movielens", mediaTypes: ["movie"], known: () => true, ease: null } as unknown as RankContext;
    const open = {
      ctx,
      info: () => undefined,
      catalogue: { counts: new Map([["movie:2", 5]]), head: new Set<string>(), known: new Set<string>() },
    } as unknown as OpenDataset;
    const rows = await scoreRanker(open, spy, {}, [user("u1")]);

    expect(seen).toHaveLength(2);
    for (const { user: u, ctx: c } of seen) {
      expect(Object.keys(u as object).sort()).toEqual(["id", "input"]);
      expect(JSON.stringify(u)).not.toContain("movie:2");
      expect(JSON.stringify(u)).not.toContain("movie:4");
      expect(c).not.toHaveProperty("catalogue");
    }
    // The scoring still sees the targets: the dealt title is a hit.
    expect(rows[0].metrics.dealt.recall).toBe(0.5);
  });

  test("rankerView copies the input, so a ranker cannot reach the user through it", () => {
    const u = user("u1");
    const v: RankerUser = rankerView(u);
    expect(v.input).toEqual(u.input);
    expect(v.input).not.toBe(u.input);
    expect(v.input[0]).not.toBe(u.input[0]);
  });
});

// A user row with `recall`, 10 hidden hits per unit of recall, and against-hits giving that row a miss ratio of `missRatio`.
const row = (userId: string, recall: number, missRatio: number | null, extra: Partial<UserRow> = {}): UserRow => {
  const hits = recall * 10;
  const passes = missRatio === null || missRatio >= 1 ? 0 : (hits * missRatio) / (1 - missRatio);
  const m = { recall, missRatio, passRate: missRatio, hits, passes } as Record<MetricName, number | null>;
  return {
    userId,
    group: "heldout",
    bucket: "50+",
    inputSize: 10,
    metrics: { dealt: m, catalogue: m },
    decks: { dealt: [], catalogue: [] },
    tapeMisses: 0,
    ...extra,
  };
};

const ids = Array.from({ length: 60 }, (_, i) => `u${i}`);
const report = (rows: Record<string, UserRow[]>): DatasetReport => ({
  dataset: "movielens",
  split: "test",
  users: ids.length,
  catalogueSize: 100,
  rankers: [],
  rows,
});

describe("the bar, applied to every candidate", () => {
  const baseRows = {
    for_you_today: ids.map((id, i) => row(id, i % 2 ? 0.1 : 0.0, 0.01)),
    popular: ids.map((id, i) => row(id, i % 2 ? 0.2 : 0.1, 0.01)),
  };

  test("a clear gain passes, a small one fails, and the baseline is the better of the two", () => {
    const bar = evaluateBar(
      report({
        ...baseRows,
        strong: ids.map((id, i) => row(id, i % 2 ? 0.3 : 0.2, 0.0)),
        weak: ids.map((id, i) => row(id, i % 2 ? 0.21 : 0.1, 0.0)),
      }),
    )!;
    expect(bar.baseline).toBe("popular");
    const v = Object.fromEntries(bar.verdicts.map((x) => [x.ranker, x.verdict]));
    expect(v).toEqual({ strong: "PASS", weak: "FAIL" });
  });

  test("a clearly higher miss ratio fails even with a clear gain; a higher absolute pass rate alone does not", () => {
    const bar = evaluateBar(report({ ...baseRows, strong: ids.map((id, i) => row(id, i % 2 ? 0.3 : 0.2, 0.3)) }))!;
    expect(bar.verdicts[0].verdict).toBe("FAIL");
    expect(bar.verdicts[0].missed?.join(" ")).toContain("miss ratio");
    const found = ids.map((id, i) => ({ ...row(id, i % 2 ? 0.3 : 0.2, 0.0), metrics: { dealt: { recall: i % 2 ? 0.3 : 0.2, missRatio: 0.0, passRate: 0.2, hits: (i % 2 ? 0.3 : 0.2) * 10, passes: 0 }, catalogue: { recall: 0, missRatio: null, passRate: null, hits: 0, passes: 0 } } as UserRow["metrics"] }));
    expect(evaluateBar(report({ ...baseRows, strong: found }))!.verdicts[0].verdict).toBe("PASS");
  });

  test("users are paired by id, not by position", () => {
    const shuffled = [...ids].reverse().map((id) => row(id, Number(id.slice(1)) % 2 ? 0.3 : 0.2, 0));
    const bar = evaluateBar(report({ ...baseRows, strong: shuffled }))!;
    expect(bar.verdicts[0].diff.mean).toBeCloseTo(0.1, 10);
    expect(bar.verdicts[0].diff.lo).toBeCloseTo(0.1, 10);
  });

  test("a failed deal or a tape miss anywhere gives no verdict", () => {
    const strong = () => ids.map((id, i) => row(id, i % 2 ? 0.3 : 0.2, 0));
    const failed = strong();
    failed[3] = row("u3", 0, 0, { error: "getDeck failed" });
    expect(evaluateBar(report({ ...baseRows, strong: failed }))!.verdicts[0].verdict).toBe("INVALID");

    const missed = strong();
    missed[5] = { ...missed[5], tapeMisses: 2 };
    expect(evaluateBar(report({ ...baseRows, strong: missed }))!.verdicts[0].verdict).toBe("INVALID");

    const baseFailed = { ...baseRows, popular: baseRows.popular.map((r, i) => (i === 0 ? { ...r, error: "boom" } : r)) };
    expect(evaluateBar(report({ ...baseFailed, strong: strong() }))!.verdicts[0].verdict).toBe("INVALID");

    expect(evaluateBar(report({ ...baseRows, strong: strong() }), 1)!.verdicts[0].verdict).toBe("INVALID");
    expect(evaluateBar(report({ ...baseRows, strong: strong() }), 0)!.verdicts[0].verdict).toBe("PASS");
  });

  test("EASE is marked as the ceiling", () => {
    const bar = evaluateBar(report({ ...baseRows, ease: ids.map((id) => row(id, 0.5, 0)) }))!;
    expect(bar.verdicts[0]).toMatchObject({ ranker: "ease", ceiling: true });
  });
});
