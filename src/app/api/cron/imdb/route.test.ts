import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GET } from "./route";

// The route's own job is the secret check; what runs after it is tested in
// src/core/imdb/daily-job.test.ts. Here: a refused request starts nothing.
// Any network call (the IMDb download) or database use would go through
// fetch or need DATABASE_URL, so both are fenced off and watched.
const saved = { fetch: globalThis.fetch, secret: process.env.CRON_SECRET, db: process.env.DATABASE_URL, env: process.env.VERCEL_ENV };
let fetches = 0;

beforeAll(() => {
  process.env.CRON_SECRET = "route-test-secret";
  delete process.env.DATABASE_URL;
  globalThis.fetch = (async () => {
    fetches++;
    throw new Error("no network in this test");
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = saved.fetch;
  if (saved.secret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved.secret;
  if (saved.db !== undefined) process.env.DATABASE_URL = saved.db;
});

afterEach(() => {
  fetches = 0;
  if (saved.env === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = saved.env;
});

describe("GET /api/cron/imdb", () => {
  for (const [name, headers] of [
    ["no authorization header", {}],
    ["a wrong secret", { authorization: "Bearer not-the-secret" }],
    ["the secret without Bearer", { authorization: "route-test-secret" }],
  ] as const) {
    test(`${name}: 401, and neither the load nor the purge starts`, async () => {
      const res = await GET(new Request("http://localhost/api/cron/imdb", { headers }));
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("Unauthorized");
      expect(fetches).toBe(0);
    });
  }

  const authorized = () =>
    GET(new Request("http://localhost/api/cron/imdb", { headers: { authorization: "Bearer route-test-secret" } }));

  test("the right secret on a preview: the same 401, and nothing starts (issue 320)", async () => {
    process.env.VERCEL_ENV = "preview";
    const res = await authorized();
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
    expect(fetches).toBe(0);
  });

  test("the right secret in production: the job runs", async () => {
    process.env.VERCEL_ENV = "production";
    const res = await authorized();
    // Every step fails on the fences above, so the job reports a failure. It got as far as the download.
    expect(res.status).toBe(500);
    expect(fetches).toBeGreaterThan(0);
  });
});
