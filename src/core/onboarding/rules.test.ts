import { describe, expect, test } from "bun:test";
import { INSTALL_SEEN_KEY, type SeenStorage } from "../install/guide";
import {
  advance,
  currentHint,
  doneKey,
  FIRST_PROGRESS,
  HINTS,
  hintToShow,
  isFinished,
  isNewAccount,
  isNewSort,
  NEW_ACCOUNT_DAYS,
  parseProgress,
  progressKey,
  readDeviceRecord,
  startingProgress,
  writeDone,
  writeProgress,
  type OnboardingEvent,
  type Progress,
} from "./rules";

class MemoryStorage implements SeenStorage {
  map = new Map<string, string>();
  refuseWrites = false;
  throwOnRead = false;
  getItem(key: string) {
    if (this.throwOnRead) throw new Error("blocked");
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.refuseWrites) throw new Error("quota");
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-28T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("isNewAccount", () => {
  test(`the window is ${NEW_ACCOUNT_DAYS} days`, () => {
    expect(NEW_ACCOUNT_DAYS).toBe(7);
  });
  test("an account created just now is new", () => {
    expect(isNewAccount({ createdAt: NOW, now: NOW })).toBe(true);
  });
  test("one millisecond short of 7 days is still new", () => {
    expect(isNewAccount({ createdAt: ago(7 * DAY - 1), now: NOW })).toBe(true);
  });
  test("exactly 7 days old is no longer new", () => {
    expect(isNewAccount({ createdAt: ago(7 * DAY), now: NOW })).toBe(false);
  });
  test("an existing account, months old, is never new", () => {
    expect(isNewAccount({ createdAt: ago(90 * DAY), now: NOW })).toBe(false);
  });
  test("an account a clock puts slightly in the future still counts as new", () => {
    expect(isNewAccount({ createdAt: new Date(NOW.getTime() + 5000), now: NOW })).toBe(true);
  });
});

describe("the hints", () => {
  test("one per button, in the buttons' order on screen, then the Profile tab", () => {
    expect(HINTS.map((h) => h.target)).toEqual(["pass", "skip", "watchlist", "seen", "profile"]);
    expect(HINTS.map((h) => h.label)).toEqual(["Pass", "Skip", "Watchlist", "Seen it", "Profile"]);
  });
  test("Skip is explained: no list, and it comes back", () => {
    const skip = HINTS.find((h) => h.target === "skip")!;
    expect(skip.text).toContain("comes back");
    expect(skip.text).toContain("no list");
  });
  test("the Profile hint names the country and services, and asks for nothing", () => {
    const profile = HINTS.find((h) => h.target === "profile")!;
    expect(profile.text).toContain("country");
    expect(profile.text).toContain("streaming services");
    expect(profile.text).toContain("if you like");
  });
  test("the first hint shows first", () => {
    expect(currentHint(FIRST_PROGRESS)?.target).toBe("pass");
  });
});

describe("the home-screen steps come first, then What's new", () => {
  const closed = { checked: true, open: false };
  const none = { pending: false };
  test("no hint before the install prompt has had its chance to open", () => {
    expect(hintToShow(FIRST_PROGRESS, { checked: false, open: false }, none)).toBeNull();
  });
  test("no hint while the install prompt is up", () => {
    expect(hintToShow(FIRST_PROGRESS, { checked: true, open: true }, none)).toBeNull();
    expect(hintToShow({ hint: 4 }, { checked: true, open: true }, none)).toBeNull();
  });
  test("once it is closed (or never opened: nothing to show), the hints start", () => {
    expect(hintToShow(FIRST_PROGRESS, closed, none)?.target).toBe("pass");
  });
  test("no hint while What's new is waiting or up, at any step, and the hints start once it is closed", () => {
    expect(hintToShow(FIRST_PROGRESS, closed, { pending: true })).toBeNull();
    expect(hintToShow({ hint: 4 }, closed, { pending: true })).toBeNull();
    // Waiting behind the install prompt: still no hint.
    expect(hintToShow(FIRST_PROGRESS, { checked: true, open: true }, { pending: true })).toBeNull();
    expect(hintToShow(FIRST_PROGRESS, closed, none)?.target).toBe("pass");
  });
  test("no hint while another layer of the shell is waiting or up, and the hints start once it is closed", () => {
    expect(hintToShow(FIRST_PROGRESS, closed, none, { pending: true })).toBeNull();
    expect(hintToShow({ hint: 4 }, closed, none, { pending: true })).toBeNull();
    expect(hintToShow(FIRST_PROGRESS, closed, none, { pending: false })?.target).toBe("pass");
  });
  test("nothing when onboarding isn't running", () => {
    expect(hintToShow(null, closed, none)).toBeNull();
  });
});

describe("advance", () => {
  const run = (events: OnboardingEvent[], from: Progress = FIRST_PROGRESS) => events.reduce(advance, from);

  test("a sort with any button moves on from each button hint, in order, to the Profile hint", () => {
    const seen: string[] = [];
    let p = FIRST_PROGRESS;
    for (let i = 0; i < 4; i++) {
      seen.push(currentHint(p)!.target);
      p = advance(p, { kind: "tapped", hintOnScreen: true });
    }
    expect(seen).toEqual(["pass", "skip", "watchlist", "seen"]);
    expect(currentHint(p)?.target).toBe("profile");
    expect(isFinished(p)).toBe(false);
  });

  test("Got it moves on from each hint, the Profile hint fifth, with no wait for sorted cards", () => {
    const p = run([{ kind: "next" }, { kind: "next" }, { kind: "next" }, { kind: "next" }]);
    expect(p).toEqual({ hint: 4 });
    expect(currentHint(p)?.target).toBe("profile");
  });

  test("a sort leaves the Profile hint up", () => {
    const at = { hint: 4 };
    expect(advance(at, { kind: "tapped", hintOnScreen: true })).toBe(at);
  });

  test("a sort made while the hint was not on screen (another layer up) uses up no hint", () => {
    for (let hint = 0; hint < HINTS.length; hint++) {
      const at = { hint };
      expect(advance(at, { kind: "tapped", hintOnScreen: false })).toBe(at);
    }
    // Three sorts behind the shell's extra layer, then one with the Pass hint showing: only the last one counts.
    const p = run([
      { kind: "tapped", hintOnScreen: false },
      { kind: "tapped", hintOnScreen: false },
      { kind: "tapped", hintOnScreen: false },
      { kind: "tapped", hintOnScreen: true },
    ]);
    expect(currentHint(p)?.target).toBe("skip");
  });

  test("Got it on the Profile hint finishes onboarding", () => {
    const p = advance({ hint: 4 }, { kind: "next" });
    expect(isFinished(p)).toBe(true);
    expect(currentHint(p)).toBeNull();
  });

  test("Hide tips finishes onboarding from any hint, the Profile hint included", () => {
    for (let hint = 0; hint < HINTS.length; hint++) {
      expect(isFinished(advance({ hint }, { kind: "hide_hints" }))).toBe(true);
    }
  });

  test("once finished, nothing moves", () => {
    const done = { hint: HINTS.length };
    for (const event of [{ kind: "tapped", hintOnScreen: true }, { kind: "next" }, { kind: "hide_hints" }] as const) {
      expect(advance(done, event)).toBe(done);
    }
  });
});

describe("isNewSort", () => {
  test("the sort count going up is a sort", () => {
    expect(isNewSort(0, 1)).toBe(true);
    expect(isNewSort(3, 4)).toBe(true);
  });
  test("a toast put back after a failed save is not a sort: the count stays put", () => {
    // A Pass (count 1), then a Skip whose save fails (count 2): the Pass's Undo comes back with a new toast id.
    expect(isNewSort(2, 2)).toBe(false);
  });
  test("an Undo offered again after it got no answer is not a sort: the count stays put", () => {
    expect(isNewSort(1, 1)).toBe(false);
  });
  test("the deck starting over for the user (count back to 0) is not a sort", () => {
    expect(isNewSort(5, 0)).toBe(false);
  });
});

describe("startingProgress", () => {
  test("a new account on a clean device starts", () => {
    expect(startingProgress({ isNew: true, device: { done: false, progress: null } })).toEqual(FIRST_PROGRESS);
  });
  test("an existing (old) account on a clean device never starts", () => {
    expect(startingProgress({ isNew: false, device: { done: false, progress: null } })).toBeNull();
  });
  test("progress on the device carries on, even once the account is past the window", () => {
    expect(startingProgress({ isNew: false, device: { done: false, progress: { hint: 2 } } })).toEqual({ hint: 2 });
  });
  test("finished on this device never starts again", () => {
    expect(startingProgress({ isNew: true, device: { done: true, progress: null } })).toBeNull();
  });
  test("storage that can't keep a mark never starts", () => {
    expect(startingProgress({ isNew: true, device: { done: null, progress: null } })).toBeNull();
  });
});

describe("the device record", () => {
  test("a clean storage reads as not done, no progress, and the probe leaves nothing", () => {
    const s = new MemoryStorage();
    expect(readDeviceRecord(s, "u1")).toEqual({ done: false, progress: null });
    expect(s.map.size).toBe(0);
  });

  test("progress round-trips, per user", () => {
    const s = new MemoryStorage();
    writeProgress(s, "u1", { hint: 2 });
    expect(readDeviceRecord(s, "u1").progress).toEqual({ hint: 2 });
    expect(readDeviceRecord(s, "u2")).toEqual({ done: false, progress: null });
  });

  test("done wins and drops the progress", () => {
    const s = new MemoryStorage();
    writeProgress(s, "u1", { hint: 4 });
    expect(writeDone(s, "u1")).toBe(true);
    expect(readDeviceRecord(s, "u1")).toEqual({ done: true, progress: null });
    expect(s.map.has(progressKey("u1"))).toBe(false);
    expect(s.map.get(doneKey("u1"))).toBeDefined();
  });

  test("onboarding's mark is separate from the home-screen prompt's", () => {
    const s = new MemoryStorage();
    writeDone(s, "u1");
    expect(s.map.has(INSTALL_SEEN_KEY)).toBe(false);
    s.map.set(INSTALL_SEEN_KEY, "seen");
    expect(readDeviceRecord(s, "u2").done).toBe(false);
  });

  test("storage that reads but refuses writes reads as unusable", () => {
    const s = new MemoryStorage();
    s.refuseWrites = true;
    expect(readDeviceRecord(s, "u1")).toEqual({ done: null, progress: null });
    expect(writeDone(s, "u1")).toBe(false);
    expect(() => writeProgress(s, "u1", FIRST_PROGRESS)).not.toThrow();
  });

  test("storage that throws on read reads as unusable", () => {
    const s = new MemoryStorage();
    s.throwOnRead = true;
    expect(readDeviceRecord(s, "u1")).toEqual({ done: null, progress: null });
  });

  test("a value written by the earlier build (with the services sheet) carries on at its hint", () => {
    expect(parseProgress('{"stage":"hints","hint":2,"sorts":1}')).toEqual({ hint: 2 });
    // Its "sheet" stage sat past the four button hints: that is now the Profile hint.
    expect(parseProgress('{"stage":"sheet","hint":4,"sorts":4}')).toEqual({ hint: 4 });
  });

  test("a progress value this build can't use reads as none", () => {
    for (const raw of ["{", "null", "[]", "{}", '{"hint":5}', '{"hint":-1}', '{"hint":1.5}', '{"hint":"1"}']) {
      expect(parseProgress(raw)).toBeNull();
    }
  });
});
