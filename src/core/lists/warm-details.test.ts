import { expect, test } from "bun:test";
import type { FetchBudget } from "../tmdb";
import type { TitleId } from "../types";
import { DETAILS_WARM, warmListedDetails } from "./warm-details";

test("hands every listed title to the TMDB module with the night's bounds, the listing's own time counted", async () => {
  const listed: TitleId[] = [{ mediaType: "movie", tmdbId: 1 }, { mediaType: "tv", tmdbId: 1 }];
  const done = { filled: 1, refreshed: 0, gone: 0, left: 1 };
  const calls: { ids: readonly TitleId[]; budget: FetchBudget }[] = [];
  let at = 1000;
  const out = await warmListedDetails({
    listed: async () => ((at = 1400), listed),
    tmdb: { refreshOldDetails: async (ids, budget) => (calls.push({ ids, budget }), done) },
    timeoutMs: 500,
    clock: () => at,
  });
  expect(out).toEqual(done);
  expect(calls[0].ids).toEqual(listed);
  expect(calls[0].budget).toMatchObject({ limit: DETAILS_WARM.perNight, concurrency: DETAILS_WARM.concurrency, deadlineAt: 1500 });
});
