// The similar-titles row (You might also like). similarTitles here uses the
// app's real dependencies: the TMDB module, the IMDb ratings table, and the
// library core. createSimilarService takes injected ones (tests).

import { PostgresRatingsStore } from "../imdb/postgres";
import { isFlagOn } from "../flags";
import { getTopRatedSeen, getUserTasteRows, getUserTitleStates } from "../library";
import type { Result } from "../result";
import { getTmdb } from "../tmdb/app-client";
import type { TitleId } from "../types";
import { createSimilarService, type SimilarService } from "./service";
import type { SimilarTitle } from "./types";

export * from "./constants";
export * from "./types";
export { createSimilarService, type SimilarLibrary, type SimilarService, type SimilarServiceDeps, type SimilarTmdb } from "./service";

let service: SimilarService | undefined;

function appService(): SimilarService {
  // taste: the For You taste profile on the row, for accounts with the for-you-v2 flag (issue 284).
  service ??= createSimilarService({
    tmdb: getTmdb(),
    ratings: new PostgresRatingsStore(),
    library: { getUserTitleStates, getTopRatedSeen },
    taste: { isOn: (userId) => isFlagOn(userId, "for-you-v2"), tmdb: getTmdb(), getUserTasteRows },
  });
  return service;
}

/** Titles to suggest under this title's card, best first. See createSimilarService for the error rules. */
export function similarTitles(userId: string, ref: TitleId): Promise<Result<SimilarTitle[]>> {
  return appService().similarTitles(userId, ref);
}
