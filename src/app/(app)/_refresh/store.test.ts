import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { VERSION_CHECK_MIN_GAP_MS } from "@/core/version/refresh";

// The store keeps its state for the life of the page: an app running "aaa"
// while the server changes under it. Each case loads a fresh copy of the store
// (a query string makes a new module) and sets up the state it starts from, so
// the cases pass in any order (`bun test --randomize`, issue 363).
// There is no `window` here, so a dismissal lives in the module alone.

type Store = typeof import("./store");
let checkVersion: Store["checkVersion"];
let currentOffer: Store["currentOffer"];
let dismissRefresh: Store["dismissRefresh"];
let setRunningVersion: Store["setRunningVersion"];
let copies = 0;
beforeEach(async () => {
  const path = `./store?case=${++copies}`;
  ({ checkVersion, currentOffer, dismissRefresh, setRunningVersion } = (await import(path)) as Store);
});

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

interface Call {
  url: string;
  init: RequestInit | undefined;
}
let calls: Call[] = [];

/** Makes fetch answer with `answer()`, and records each call. */
function serve(answer: (init: RequestInit | undefined) => Promise<Response>) {
  calls = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return answer(init);
  }) as typeof fetch;
}
const version = (sha: unknown) => () => Promise.resolve(Response.json({ sha, env: null }));
const down = () => Promise.reject(new TypeError("fetch failed"));

const T0 = 1_000_000;

/** Starts a case from an app running "aaa" whose last check, at `at`, answered `sha`. */
async function answered(sha: string, at: number) {
  setRunningVersion("aaa");
  serve(version(sha));
  await checkVersion(at);
  expect(currentOffer()).toBe(sha);
}

describe("the version check", () => {
  test("nothing is asked before the running version is known", async () => {
    serve(version("bbb"));
    await checkVersion(T0);
    expect(calls).toEqual([]);
    expect(currentOffer()).toBeNull();
  });

  test("each check asks /api/version uncached, with a timeout", async () => {
    setRunningVersion("aaa");
    serve(down);
    await checkVersion(T0);
    expect(calls.length).toBe(1);
    expect(calls[0]?.url).toBe("/api/version");
    expect(calls[0]?.init?.cache).toBe("no-store");
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(currentOffer()).toBeNull();
  });

  test("a failed check does not use up the gap: the next one asks at once and shows the new version", async () => {
    setRunningVersion("aaa");
    serve(down);
    await checkVersion(T0);
    // That check failed at T0. The server is back a second later, as a new version.
    serve(version("bbb"));
    await checkVersion(T0 + 1_000);
    expect(calls.length).toBe(1);
    expect(currentOffer()).toBe("bbb");
  });

  test("an answered check starts the gap", async () => {
    await answered("bbb", T0 + 1_000);
    serve(version("ccc"));
    await checkVersion(T0 + 1_000 + VERSION_CHECK_MIN_GAP_MS - 1);
    expect(calls).toEqual([]);
    expect(currentOffer()).toBe("bbb");
    await checkVersion(T0 + 1_000 + VERSION_CHECK_MIN_GAP_MS);
    expect(calls.length).toBe(1);
    expect(currentOffer()).toBe("ccc");
  });

  test("an error answer and an answer with no version change nothing and leave the next check due", async () => {
    await answered("ccc", T0);
    const t = T0 + 10 * VERSION_CHECK_MIN_GAP_MS;
    serve(() => Promise.resolve(new Response("no", { status: 503 })));
    await checkVersion(t);
    serve(() => Promise.resolve(new Response("not json")));
    await checkVersion(t + 1);
    expect(calls.length).toBe(1);
    expect(currentOffer()).toBe("ccc");
    serve(version("ddd"));
    await checkVersion(t + 2);
    expect(calls.length).toBe(1);
    expect(currentOffer()).toBe("ddd");
  });

  test("a check that never answers is given up when its signal fires, and the next check goes out", async () => {
    await answered("ddd", T0);
    const t = T0 + 20 * VERSION_CHECK_MIN_GAP_MS;
    let giveUp: (() => void) | undefined;
    // Stands in for a hung request: it settles only when told to, the way fetch rejects when its signal aborts.
    serve(
      () =>
        new Promise<Response>((_, reject) => {
          giveUp = () => reject(new DOMException("timed out", "TimeoutError"));
        }),
    );
    const hung = checkVersion(t);
    // While it is out, no second request is sent.
    await checkVersion(t + 1);
    expect(calls.length).toBe(1);
    giveUp?.();
    await hung;
    serve(version("eee"));
    await checkVersion(t + 2);
    expect(calls.length).toBe(1);
    expect(currentOffer()).toBe("eee");
  });

  test("a dismissal hides that version and a later one is offered again", async () => {
    await answered("eee", T0);
    const t = T0 + 30 * VERSION_CHECK_MIN_GAP_MS;
    dismissRefresh();
    expect(currentOffer()).toBeNull();
    serve(version("eee"));
    await checkVersion(t);
    expect(currentOffer()).toBeNull();
    serve(version("fff"));
    await checkVersion(t + VERSION_CHECK_MIN_GAP_MS);
    expect(currentOffer()).toBe("fff");
  });

  test("the server back on the running version: no prompt", async () => {
    await answered("fff", T0);
    serve(version("aaa"));
    await checkVersion(T0 + 40 * VERSION_CHECK_MIN_GAP_MS);
    expect(currentOffer()).toBeNull();
  });
});
