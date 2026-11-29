import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { listsTabHref, rememberSeenSort, rememberedSeenSort, subscribeSeenSort } from "./seen-sort-memory";

function fakeStorage(store = new Map<string, string>()) {
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}

const g = globalThis as { window?: unknown };
// Other test files tell the server from the browser by whether `window` exists at all, so it is removed again,
// not left set to undefined.
const had = "window" in g;
const before = g.window;
beforeEach(() => {
  g.window = { localStorage: fakeStorage() };
});
afterEach(() => {
  if (had) g.window = before;
  else delete g.window;
});

describe("the Seen list's remembered sort", () => {
  test("nothing remembered: the plain Lists link", () => {
    expect(rememberedSeenSort()).toBeNull();
    expect(listsTabHref(rememberedSeenSort())).toBe("/lists");
  });

  test("a chosen sort comes back and goes into the Lists link", () => {
    rememberSeenSort("rating_desc");
    expect(rememberedSeenSort()).toBe("rating_desc");
    expect(listsTabHref(rememberedSeenSort())).toBe("/lists?ssort=rating_desc");
  });

  test("choosing the default clears it", () => {
    rememberSeenSort("imdb_asc");
    rememberSeenSort("updated_desc");
    expect(rememberedSeenSort()).toBeNull();
  });

  test("a stored value that is no sort is ignored", () => {
    g.window = { localStorage: fakeStorage(new Map([["potatoSeenSort", "<script>"]])) };
    expect(rememberedSeenSort()).toBeNull();
  });

  test("storage that throws forgets and never throws", () => {
    const broken = () => {
      throw new Error("denied");
    };
    g.window = { localStorage: { getItem: broken, setItem: broken, removeItem: broken } };
    expect(() => rememberSeenSort("rating_desc")).not.toThrow();
    expect(rememberedSeenSort()).toBeNull();
  });

  test("a listener hears each change until it unsubscribes", () => {
    let heard = 0;
    const stop = subscribeSeenSort(() => heard++);
    rememberSeenSort("title_asc");
    stop();
    rememberSeenSort("year_desc");
    expect(heard).toBe(1);
  });
});
