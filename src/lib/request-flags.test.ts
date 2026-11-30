import { describe, expect, test } from "bun:test";
import { createFlags } from "@/core/flags";
import { createRequestFlags } from "./request-flags";

// A test-only flag, on for user-a alone.
const flags = createFlags(["test-flag"] as const, {
  read: async (flag, userId) => ({ released: false, granted: flag === "test-flag" && userId === "user-a" }),
});

const as = (id: string | null) => createRequestFlags(flags, async () => (id === null ? null : { id }));

/** What Next.js's notFound() throws: an error whose digest names a 404. */
async function thrownDigest(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return String((error as { digest?: unknown }).digest);
  }
}

describe("request flags", () => {
  test("isOn follows the request's user", async () => {
    expect(await as("user-a").isOn("test-flag")).toBe(true);
    expect(await as("user-b").isOn("test-flag")).toBe(false);
    expect(await as(null).isOn("test-flag")).toBe(false);
  });

  test("orNotFound lets the granted account through and answers 404 to everyone else", async () => {
    expect(await thrownDigest(() => as("user-a").orNotFound("test-flag"))).toBeNull();
    expect(await thrownDigest(() => as("user-b").orNotFound("test-flag"))).toContain("404");
    expect(await thrownDigest(() => as(null).orNotFound("test-flag"))).toContain("404");
  });

  test("offResponse is null for the granted account and a 404 for everyone else", async () => {
    expect(await as("user-a").offResponse("test-flag")).toBeNull();
    expect((await as("user-b").offResponse("test-flag"))?.status).toBe(404);
    expect((await as(null).offResponse("test-flag"))?.status).toBe(404);
  });

  test("a name that is not a flag is a type error, and off", async () => {
    // @ts-expect-error a name that is not in the list is a type error
    expect(await as("user-a").isOn("not-a-flag")).toBe(false);
  });
});
