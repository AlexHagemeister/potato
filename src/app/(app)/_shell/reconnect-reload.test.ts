import { describe, expect, test } from "bun:test";
import { markErrorScreen, navigationTarget, reloadTarget } from "./reconnect-reload";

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
    expect(reloadTarget("/", "skeleton", false, "/lists")).toBe("/");
  });

  test("leaves a screen that shows something alone, such as one reached by Back", () => {
    expect(reloadTarget("/lists", null, false, "/")).toBeNull();
  });

  test("waits while someone is typing or has a dialog open, such as search pulled down over the grey screen", () => {
    expect(reloadTarget("/lists", "skeleton", true, "/lists")).toBeNull();
  });

  test("does nothing when no screen failed offline", () => {
    expect(reloadTarget(null, "skeleton", false, "/")).toBeNull();
    expect(reloadTarget(null, null, false, "/")).toBeNull();
  });

  test("loads the page as it is while an error screen that showed offline is up, its data having got through", () => {
    expect(reloadTarget(null, "offline-error", false, "/lists?sort=rating")).toBe("/lists?sort=rating");
  });

  test("waits while someone is typing or has a dialog open over an error screen that showed offline", () => {
    expect(reloadTarget(null, "offline-error", true, "/lists")).toBeNull();
  });

  test("leaves an error screen that showed online as it is, whatever failed offline before", () => {
    expect(reloadTarget(null, null, false, "/lists")).toBeNull();
    expect(reloadTarget("/friends", null, false, "/lists")).toBeNull();
  });
});

describe("markErrorScreen", () => {
  const element = () => {
    const marks: string[] = [];
    return { marks, setAttribute: (name: string) => void marks.push(name) };
  };

  test("marks an error screen that shows while offline, so the reconnect loads the page", () => {
    const shown = element();
    markErrorScreen(shown, false);
    expect(shown.marks).toEqual(["data-screen-error-offline"]);
  });

  test("leaves an error screen that shows online unmarked, so it behaves as before", () => {
    const shown = element();
    markErrorScreen(shown, true);
    expect(shown.marks).toEqual([]);
  });
});
