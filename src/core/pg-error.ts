/** The Postgres error code (SQLSTATE) of a database error, looking through Drizzle's wrapper. */
export function pgErrorCode(error: unknown): string | undefined {
  let e: unknown = error;
  for (let depth = 0; e && depth < 5; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** foreign_key_violation: here, a user id with no users row. */
export const FOREIGN_KEY_VIOLATION = "23503";

/** unique_violation: a unique index already holds this value. */
export const UNIQUE_VIOLATION = "23505";

/** deadlock_detected: two statements each waited on the other, and Postgres ended this one. Nothing it wrote was kept. */
export const DEADLOCK_DETECTED = "40P01";
