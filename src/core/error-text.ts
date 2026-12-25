// What a log line or a cron's answer says about an error. Drizzle's message for a failed query lists every parameter,
// so a statement over a few thousand titles makes one of hundreds of kilobytes, and printing the error object repeats
// it. The database's own reason sits in the cause.

const MAX_LENGTH = 300;

const cut = (text: string) => (text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}... (${text.length} characters)` : text);

/** An error's message, and its cause's, each cut to a few hundred characters. */
export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return cut(String(err));
  return err.cause instanceof Error ? `${cut(err.message)} (cause: ${cut(err.cause.message)})` : cut(err.message);
}
