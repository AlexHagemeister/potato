// The TMDB module (CLAUDE.md architecture rule 4): the only code that talks to TMDB.

export * from "./client";
export { getTmdb, withDeferredCacheWrites, withDeferredRefresh } from "./app-client";
export * from "./images";
export * from "./types";
export { isPermanentTmdbFailure, TmdbError } from "./http";
export { pickTrailer, type DetailsCore } from "./normalize";
