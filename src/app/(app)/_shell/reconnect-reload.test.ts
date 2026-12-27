import { describe, expect, test } from "bun:test";
import { navigationTarget, reloadTarget } from "./reconnect-reload";

const base = "http://localhost:3000/";

describe("navigationTarget", () => {
  test("the router's request for a screen names that screen, without Next's cache key", () => {
    const init = { headers: { rsc: "1", "next-router-state-tree": "%5B%5D", "next-url": "/" } };
    expect(navigationTarget("/lists?_rsc=abc", init, base)).toBe("/lists");
    expect(navigationTarget(new URL("http://localhost:3000/lists?sort=rating&_rsc=abc"), init, base)).toBe("/lists?sort=rating");
  });

  test("a prefetch, a server action, and the app's own requests are not screens", () => {
    const others: RequestInit[] = [
      { headers: { rsc: "1", "next-router-prefetch": "1" } },
      { headers: { rsc: "1", "next-router-prefetch": "1", "next-router-segment-prefetch": "/_tree" } },
      { method: "POST", headers: { "next-action": "id", accept: "text/x-component" } },
      { method: "POST", body: "{}", keepalive: true },
      {},
    ];
    for (const init of others) expect(navigationTarget("/friends", init, base)).toBeNull();
    expect(navigationTarget("/api/deck", undefined, base)).toBeNull();
  });
});

describe("reloadTarget", () => {
  test("loads the screen that failed offline while the grey placeholder is on screen", () => {
    expect(reloadTarget("/", true, false)).toBe("/");
  });

  test("leaves a screen that shows something alone, such as one reached by Back", () => {
    expect(reloadTarget("/lists", false, false)).toBeNull();
  });

  test("waits while someone is typing or has a dialog open, such as search pulled down over the grey screen", () => {
    expect(reloadTarget("/lists", true, true)).toBeNull();
  });

  test("does nothing when no screen failed offline", () => {
    expect(reloadTarget(null, true, false)).toBeNull();
    expect(reloadTarget(null, false, false)).toBeNull();
  });
});
