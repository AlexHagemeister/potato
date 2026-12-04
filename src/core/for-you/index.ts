// For You, the new ranker (issue 284): signed votes over TMDB recommendation
// lists fused with a taste profile, dealt with a seeded, diversified draw.
// Pure functions only. The deck service feeds it (src/core/deck-service/for-you.ts)
// from the TMDB module's caches and the title_facts table, behind the
// for-you-v2 flag; the similar row re-ranks with its profile (./similar.ts).
//
// A deal, in order:
// 1. chooseVoters(sorted): the sorted titles whose cached recommendation lists vote.
// 2. planDiscover(sorted, facts, mediaTypes): at most FRESH_LOOKUPS discover and credits lookups.
// 3. shortlistFor(...): the DETAILS_CAP candidates to read details for.
// 4. rankForYou(input, FOR_YOU_PARAMS, seed): the deal, best first, with each title's score.

export * from "./constants";
export * from "./types";
export { buildProfile, detailValues, profileScore, profileStats, signalWeight, DETAIL_KINDS, type DetailKind, type Profile } from "./profile";
export { buildPool, chooseVoters, planDiscover, queryKey, shortlistPool, type Pool, type PoolEntry } from "./pool";
export { dealForYou, rankForYou, scoreCandidates, shortlistFor } from "./rank";
export { anchorQueries, tasteScores, type TasteCandidate } from "./similar";
