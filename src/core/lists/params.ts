// The list a Lists address names. Pure and browser-safe: the Lists screen
// imports it directly, not through index.ts, which also exports the server
// reads (and through them the database schema).
import { LIST_STATUSES, type ListStatus } from "../types";

/** The list an address names (`?list=seen`). Anything else opens the Watchlist. */
export function listFromParam(value: unknown): ListStatus {
  return (LIST_STATUSES as readonly unknown[]).includes(value) ? (value as ListStatus) : "watchlist";
}
