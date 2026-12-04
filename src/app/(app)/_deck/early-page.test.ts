import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_DECK_CHOICE, type DeckChoice } from "@/core/filters";
import { deckPageUrl, earlyDeckScript, takeEarlyDeckPage } from "./early-page";

const g = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  // Deleted, not set to undefined: other test files tell server from browser by whether `window` exists.
  delete g.window;
});

/** Runs the inline script with a fake fetch, as a browser would while parsing the HTML. */
function runScript(script: string, fetchImpl: (url: string) => Promise<{ json(): Promise<unknown> }>) {
  const win: Record<string, unknown> = {};
  g.window = win;
  new Function("window", "fetch", script)(win, fetchImpl);
  return win;
}

describe("deckPageUrl", () => {
  test("a first page names its deal, and a cursor wins over the seed", () => {
    expect(deckPageUrl(DEFAULT_DECK_CHOICE, null, "abc")).toBe("/api/deck?shuffle=abc");
    expect(deckPageUrl(DEFAULT_DECK_CHOICE, "cur", "abc")).toBe("/api/deck?cursor=cur");
    expect(deckPageUrl(DEFAULT_DECK_CHOICE, null, null)).toBe("/api/deck");
  });

  test("carries the mode and filters", () => {
    const choice: DeckChoice = { ...DEFAULT_DECK_CHOICE, mode: "top_rated" };
    expect(deckPageUrl(choice, null, "s")).toBe("/api/deck?mode=top_rated&shuffle=s");
  });
});

describe("the early first page", () => {
  test("the store takes the script's answer for the same URL, once", async () => {
    const asked: string[] = [];
    runScript(earlyDeckScript("/api/deck?shuffle=abc"), async (url) => {
      asked.push(url);
      return { json: async () => ({ ok: true, page: "first" }) };
    });
    expect(asked).toEqual(["/api/deck?shuffle=abc"]);
    expect(await takeEarlyDeckPage("/api/deck?shuffle=abc")).toEqual({ ok: true, page: "first" });
    expect(takeEarlyDeckPage("/api/deck?shuffle=abc")).toBeNull();
  });

  test("another URL gets nothing, and the answer is gone after that", () => {
    runScript(earlyDeckScript("/api/deck?shuffle=abc"), async () => ({ json: async () => ({}) }));
    expect(takeEarlyDeckPage("/api/deck?shuffle=xyz")).toBeNull();
    expect(takeEarlyDeckPage("/api/deck?shuffle=abc")).toBeNull();
  });

  test("a failed request answers null, so the store fetches as usual", async () => {
    runScript(earlyDeckScript("/api/deck"), () => Promise.reject(new TypeError("offline")));
    expect(await takeEarlyDeckPage("/api/deck")).toBeNull();
  });

  test("no value can close the script element", () => {
    expect(earlyDeckScript("/api/deck?x=</script><b>")).not.toContain("<");
  });

  test("nothing to take on the server, or when no script ran", () => {
    expect(takeEarlyDeckPage("/api/deck")).toBeNull();
    g.window = {};
    expect(takeEarlyDeckPage("/api/deck")).toBeNull();
  });
});
