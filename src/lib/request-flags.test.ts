import { describe, expect, test } from "bun:test";
import { createFlags } from "@/core/flags";
import { createRequestFlags, type Platform, ROUTE_METHODS, type RouteMethod } from "./request-flags";

// A test-only flag, on for user-a alone.
const flags = createFlags(["test-flag"] as const, {
  read: async (flag, userId) => ({ released: false, granted: flag === "test-flag" && userId === "user-a" }),
});

const as = (id: string | null, platform: Platform = "node") =>
  createRequestFlags(flags, async () => (id === null ? null : { id }), platform);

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

  describe("route (issue 262)", () => {
    let ran = 0;
    const served = async () => {
      ran++;
      return new Response("served", { status: 200 });
    };
    const call = (
      id: string | null,
      handlers: Parameters<ReturnType<typeof as>["route"]>[1],
      method: RouteMethod,
      platform: Platform = "node",
    ) => as(id, platform).route("test-flag", handlers)[method](new Request("http://localhost/api/x", { method }), undefined);

    /** What every hidden answer must be under next start: a path that never existed answers every method 404. */
    function expectHidden(response: Response) {
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }

    test("a served method runs for the granted account", async () => {
      ran = 0;
      expect((await call("user-a", { POST: served }, "POST")).status).toBe(200);
      expect(ran).toBe(1);
    });

    test("a served method answers an empty 404 to a flag-off or signed-out caller, and never runs", async () => {
      ran = 0;
      for (const id of ["user-b", null]) {
        const response = await call(id, { POST: served }, "POST");
        expectHidden(response);
        expect(await response.text()).toBe("");
      }
      expect(ran).toBe(0);
    });

    test("under next start, every method the route does not serve answers the same 404, to everyone, OPTIONS included", async () => {
      ran = 0;
      for (const id of ["user-a", "user-b", null]) {
        for (const method of ROUTE_METHODS.filter((m) => m !== "POST")) {
          expectHidden(await call(id, { POST: served }, method));
        }
      }
      expect(ran).toBe(0);
    });

    test("on Vercel, OPTIONS answers as an unknown path does there (issue 344): 204, empty, no Allow", async () => {
      ran = 0;
      for (const id of ["user-a", "user-b", null]) {
        const response = await call(id, { POST: served }, "OPTIONS", "vercel");
        expect(response.status).toBe(204);
        expect(response.headers.get("allow")).toBeNull();
        expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
        expect(await response.text()).toBe("");
      }
      // A route that serves OPTIONS answers it only with the flag on; off, the same 204.
      expect((await call("user-a", { OPTIONS: served }, "OPTIONS", "vercel")).status).toBe(200);
      expect((await call("user-b", { OPTIONS: served }, "OPTIONS", "vercel")).status).toBe(204);
      // Every other method still answers the empty 404, served or not.
      for (const id of ["user-b", null]) {
        for (const method of ROUTE_METHODS.filter((m) => m !== "OPTIONS")) {
          expectHidden(await call(id, { POST: served }, method, "vercel"));
        }
      }
      expect(ran).toBe(1);
    });

    test("HEAD follows GET when the route serves GET", async () => {
      expect((await call("user-a", { GET: served }, "HEAD")).status).toBe(200);
      expectHidden(await call("user-b", { GET: served }, "HEAD"));
      expectHidden(await call("user-a", { POST: served }, "HEAD"));
    });
  });

  test("a name that is not a flag is a type error, and off", async () => {
    // @ts-expect-error a name that is not in the list is a type error
    expect(await as("user-a").isOn("not-a-flag")).toBe(false);
  });
});
