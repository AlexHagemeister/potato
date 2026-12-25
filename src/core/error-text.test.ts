import { expect, test } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm";
import { errorText } from "./error-text";

test("a failed query over thousands of titles is a short text that still gives the database's reason", () => {
  const params = Array.from({ length: 6000 }, (_, i) => `tmdb:v1:details:/movie/${i}?language=en-US`);
  const err = new DrizzleQueryError("select 1", params, new Error("connection refused"));
  expect(err.message.length).toBeGreaterThan(100_000);
  const text = errorText(err);
  expect(text.length).toBeLessThan(800);
  expect(text).toStartWith("Failed query: select 1");
  expect(text).toEndWith("(cause: connection refused)");
});

test("a short message is left as it is, and anything can be thrown", () => {
  expect(errorText(new Error("tmdb down"))).toBe("tmdb down");
  expect(errorText("plain")).toBe("plain");
  expect(errorText(undefined)).toBe("undefined");
});
