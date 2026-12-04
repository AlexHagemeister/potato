// For You, the new ranker (issue 284): signed votes over TMDB recommendation
// lists fused with a taste profile, dealt with a seeded, diversified draw.
// Pure functions only, for now: the service that feeds it (the raw-details
// table, cached lists, the flag) comes in the next PR.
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
