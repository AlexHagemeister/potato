import { pgErrorCode } from "../pg-error";

/**
 * What a log may say about a failure around a device: its kind and nothing else. A failed query's own message
 * carries its parameters, which are the device's secret address and keys.
 */
export function safeError(error: unknown): string {
  const code = pgErrorCode(error);
  return `${error instanceof Error ? error.name : "unknown"}${code ? ` (${code})` : ""}`;
}
