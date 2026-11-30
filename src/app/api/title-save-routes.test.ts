// The routes every save that touches a title's row goes through (issue 113). Each must refuse what a server
// action refused for free (a post from another site), answer a signed-out or malformed save with words and
// never a 500, and say so in its own wording.

import { beforeEach, describe, expect, mock, test } from "bun:test";

let signedIn = false;

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => (signedIn ? { id: "user-1" } : null),
}));

const SIGNED_OUT = "You're signed out. Sign in again to save.";

// A query string loads a fresh copy of each route, so no other test file's mocks stand in for what it imports.
async function load(path: string): Promise<(request: Request) => Promise<Response>> {
  const route = (await import(`${path}?routes`)) as { POST: (request: Request) => Promise<Response> };
  return route.POST;
}

const routes = [
  { url: "/api/deck/sort", POST: await load("./deck/sort/route"), refused: "Couldn't save. Try again." },
  { url: "/api/deck/seen", POST: await load("./deck/seen/route"), refused: "Couldn't save. Try again." },
  { url: "/api/deck/undo", POST: await load("./deck/undo/route"), refused: "Couldn't undo. Try again." },
  { url: "/api/title/sort", POST: await load("./title/sort/route"), refused: "Couldn't save. Try again." },
  { url: "/api/title/undo", POST: await load("./title/undo/route"), refused: "Couldn't undo. Try again." },
  { url: "/api/lists/seen", POST: await load("./lists/seen/route"), refused: "Couldn't save that. Try again." },
  { url: "/api/lists/watchlist", POST: await load("./lists/watchlist/route"), refused: "Couldn't save that. Try again." },
  { url: "/api/lists/rating", POST: await load("./lists/rating/route"), refused: "Couldn't save that. Try again." },
  { url: "/api/lists/rating/remove", POST: await load("./lists/rating/remove/route"), refused: "Couldn't remove. Try again." },
  { url: "/api/lists/undo", POST: await load("./lists/undo/route"), refused: "Couldn't save that. Try again." },
];

const VALID = {
  kind: "pass",
  title: { mediaType: "movie", tmdbId: 603 },
  rating: 8,
  review: "",
  shown: { rating: 7, review: null },
  outcome: { previous: null, current: null },
};

function post(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body,
  });
}

beforeEach(() => {
  signedIn = false;
});

describe.each(routes)("POST $url", ({ url, POST, refused }) => {
  test("a post from another site is refused before anything is read (403), in the route's own words", async () => {
    for (const site of ["cross-site", "same-site"]) {
      signedIn = true;
      const response = await POST(post(url, JSON.stringify(VALID), { "sec-fetch-site": site }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: refused });
    }
  });

  test("a body not sent as JSON is refused (415): a form on another site cannot post here", async () => {
    signedIn = true;
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const response = await POST(post(url, JSON.stringify(VALID), { "content-type": type }));
      expect(response.status).toBe(415);
      expect(await response.json()).toEqual({ ok: false, error: refused });
    }
  });

  test("a body that is not JSON is refused (400)", async () => {
    signedIn = true;
    const response = await POST(post(url, "{not json"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: refused });
  });

  test("signed out: answered with the signed-out words the screens show, and nothing saved", async () => {
    const response = await POST(post(url, JSON.stringify(VALID)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: false, error: SIGNED_OUT });
  });

  test("an answer is never stored", async () => {
    const response = await POST(post(url, JSON.stringify(VALID)));
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test.each([
    ["an empty object", "{}"],
    ["a list", "[1,2]"],
    ["a string", '"pass"'],
    ["null", "null"],
    ["fields of the wrong type", JSON.stringify({ kind: 5, title: "movie:603", rating: "8", review: 9, shown: "x", outcome: 3 })],
    ["a title with no id", JSON.stringify({ ...VALID, title: { mediaType: "movie" } })],
    ["a title that is null", JSON.stringify({ ...VALID, title: null })],
  ])("signed in, %s is refused with words, never a 500", async (_name, body) => {
    signedIn = true;
    const response = await POST(post(url, body));
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { ok: boolean; error?: string };
    expect(answer.ok).toBe(false);
    expect(typeof answer.error).toBe("string");
    expect(answer.error).not.toBe("");
  });
});
