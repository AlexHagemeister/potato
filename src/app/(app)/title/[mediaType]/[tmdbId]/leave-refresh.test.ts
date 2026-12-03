import { describe, expect, test } from "bun:test";
import { afterLeaving, whenBackOnline } from "./leave-refresh";

describe("afterLeaving", () => {
  test("leaving with no connection never refreshes at once (issue 198): it waits for the connection", () => {
    // Search, after a save on a card opened from it: the issue's steps.
    expect(afterLeaving({ justLeft: true, onLists: false, online: false })).toBe("refresh_when_online");
    expect(afterLeaving({ justLeft: true, onLists: true, online: false })).toBe("refresh_when_online");
    // A save that settled after the card left, with Lists showing.
    expect(afterLeaving({ justLeft: false, onLists: true, online: false })).toBe("refresh_when_online");
  });

  test("online, it refreshes as before: the screen showing after leaving, or Lists when a save settles after leaving", () => {
    expect(afterLeaving({ justLeft: true, onLists: false, online: true })).toBe("refresh");
    expect(afterLeaving({ justLeft: true, onLists: true, online: true })).toBe("refresh");
    expect(afterLeaving({ justLeft: false, onLists: true, online: true })).toBe("refresh");
  });

  test("a save that settles after leaving, off Lists, only marks Lists stale, online or not", () => {
    expect(afterLeaving({ justLeft: false, onLists: false, online: true })).toBe("mark_stale");
    expect(afterLeaving({ justLeft: false, onLists: false, online: false })).toBe("mark_stale");
  });
});

describe("whenBackOnline", () => {
  test("refreshes only Lists, the screen the kept rows belong to; elsewhere Lists is marked to reload", () => {
    expect(whenBackOnline({ onLists: true })).toBe("refresh");
    // By now the user may be on another card with its sheet open: a refresh would start it over.
    expect(whenBackOnline({ onLists: false })).toBe("mark_stale");
  });
});
