import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import {
  getChangeVersion,
  getPendingTitles,
  getReadAgainVersion,
  getServerPendingTitles,
  getServerReadAgainVersion,
  MARK_MS,
  msSinceTitleWrite,
  noteTitleChange,
  READ_AGAIN_MS,
  startTitleChange,
  subscribeTitleChanges,
  titlesChangedSince,
  titlesToReadAgainSince,
  whenTitleWritesSettled,
} from "./library-changes";

// The module keeps its state for the life of the page, so each test reads versions relative to where it starts.

const arrival = { mediaType: "movie", tmdbId: 329865 } as const;
const arrivalKey = "movie:329865";
// The same ID as a series: a different title (CLAUDE.md rule 1).
const seriesSameId = { mediaType: "tv", tmdbId: 329865 } as const;

describe("noteTitleChange", () => {
  test("moves the version and logs the title", () => {
    const at = getChangeVersion();
    noteTitleChange(arrival);
    expect(getChangeVersion()).toBe(at + 1);
    expect(titlesChangedSince(at)).toEqual(new Set([arrivalKey]));
  });
});

describe("startTitleChange (issue 187)", () => {
  test("marks the title pending without moving the version or the log", () => {
    const at = getChangeVersion();
    const finish = startTitleChange(arrival);
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    expect(getChangeVersion()).toBe(at);
    expect(titlesChangedSince(at)).toEqual(new Set());
    finish();
  });

  test("finish clears the mark and notes the change in the same step", () => {
    const at = getChangeVersion();
    const finish = startTitleChange(arrival);
    const seen: { pending: boolean; version: number }[] = [];
    const stop = subscribeTitleChanges(() => seen.push({ pending: getPendingTitles().has(arrivalKey), version: getChangeVersion() }));
    finish();
    stop();
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
    expect(getChangeVersion()).toBe(at + 1);
    expect(titlesChangedSince(at)).toEqual(new Set([arrivalKey]));
    // Listeners never see the mark gone with the version unmoved: a screen would show a status read before the write.
    expect(seen).toEqual([{ pending: false, version: at + 1 }]);
  });

  test("listeners hear the start, so a screen can hide the status at once", () => {
    let heard = 0;
    const stop = subscribeTitleChanges(() => heard++);
    const finish = startTitleChange(arrival);
    expect(heard).toBe(1);
    finish();
    stop();
  });

  test("a second finish does nothing", () => {
    const finish = startTitleChange(arrival);
    finish();
    const at = getChangeVersion();
    finish();
    expect(getChangeVersion()).toBe(at);
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
  });

  test("overlapping writes to one title: pending until the last one finishes", () => {
    const first = startTitleChange(arrival);
    const second = startTitleChange(arrival);
    first();
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    // A repeated finish of the first must not end the second's mark.
    first();
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    second();
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
  });

  test("the mark is per title: media type and ID together", () => {
    const finish = startTitleChange(seriesSameId);
    expect(getPendingTitles().has("tv:329865")).toBe(true);
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
    finish();
  });

  test("the pending snapshot stays the same object until it changes (useSyncExternalStore)", () => {
    const before = getPendingTitles();
    expect(getPendingTitles()).toBe(before);
    const finish = startTitleChange(arrival);
    const during = getPendingTitles();
    expect(during).not.toBe(before);
    expect(getPendingTitles()).toBe(during);
    noteTitleChange(seriesSameId); // a landed write elsewhere leaves the pending set alone
    expect(getPendingTitles()).toBe(during);
    finish();
    expect(getPendingTitles()).not.toBe(during);
  });

  test("with nothing pending, the snapshot is the server's own object, so hydration renders nothing again", () => {
    expect(getPendingTitles()).toBe(getServerPendingTitles());
    const finish = startTitleChange(arrival);
    expect(getPendingTitles()).not.toBe(getServerPendingTitles());
    finish();
    expect(getPendingTitles()).toBe(getServerPendingTitles());
  });

  test("the server renders nothing pending", () => {
    const finish = startTitleChange(arrival);
    expect(getServerPendingTitles().size).toBe(0);
    finish();
  });
});

describe("a write that never settles (issue 192)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("the mark ends after MARK_MS, and the change is noted then", () => {
    const at = getChangeVersion();
    startTitleChange(arrival);
    jest.advanceTimersByTime(MARK_MS - 1);
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    expect(getChangeVersion()).toBe(at);
    jest.advanceTimersByTime(1);
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
    expect(titlesChangedSince(at)).toEqual(new Set([arrivalKey]));
  });

  test("a finish after the mark ran out notes the change again, since the write may have landed", () => {
    const finish = startTitleChange(arrival);
    jest.advanceTimersByTime(MARK_MS);
    const at = getChangeVersion();
    finish();
    expect(titlesChangedSince(at)).toEqual(new Set([arrivalKey]));
    // And only once.
    const after = getChangeVersion();
    finish();
    expect(getChangeVersion()).toBe(after);
  });

  test("a mark that ran out, finished late, leaves another write's mark on the same title alone", () => {
    const stalled = startTitleChange(arrival);
    jest.advanceTimersByTime(MARK_MS - 1000);
    const second = startTitleChange(arrival);
    jest.advanceTimersByTime(1000);
    // The first ran out; the second is still on its way.
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    stalled();
    expect(getPendingTitles().has(arrivalKey)).toBe(true);
    second();
    expect(getPendingTitles().has(arrivalKey)).toBe(false);
  });

  test("a write that settles in time has no expiry left behind", () => {
    const finish = startTitleChange(arrival);
    finish();
    const at = getChangeVersion();
    jest.advanceTimersByTime(MARK_MS * 2);
    expect(getChangeVersion()).toBe(at);
  });
});

describe("a read again after each settled write (issue 197)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("READ_AGAIN_MS after the write settles, the title is asked to be read again, once", () => {
    const at = getReadAgainVersion();
    const finish = startTitleChange(arrival);
    finish();
    jest.advanceTimersByTime(READ_AGAIN_MS - 1);
    expect(titlesToReadAgainSince(at)).toEqual(new Set());
    jest.advanceTimersByTime(1);
    expect(titlesToReadAgainSince(at)).toEqual(new Set([arrivalKey]));
    jest.advanceTimersByTime(READ_AGAIN_MS * 10);
    expect(getReadAgainVersion()).toBe(at + 1);
  });

  test("the ask is not a change: no version moves, nothing is marked, and listeners hear it", () => {
    const finish = startTitleChange(seriesSameId);
    finish();
    const version = getChangeVersion();
    const pending = getPendingTitles();
    let heard = 0;
    const stop = subscribeTitleChanges(() => heard++);
    jest.advanceTimersByTime(READ_AGAIN_MS);
    stop();
    expect(heard).toBe(1);
    expect(getChangeVersion()).toBe(version);
    expect(getPendingTitles()).toBe(pending);
  });

  test("the ask names the title by media type and ID", () => {
    const at = getReadAgainVersion();
    startTitleChange(seriesSameId)();
    jest.advanceTimersByTime(READ_AGAIN_MS);
    expect(titlesToReadAgainSince(at)).toEqual(new Set(["tv:329865"]));
  });

  test("a mark that ran out asks too", () => {
    const at = getReadAgainVersion();
    startTitleChange(arrival);
    jest.advanceTimersByTime(MARK_MS + READ_AGAIN_MS);
    expect(titlesToReadAgainSince(at)).toEqual(new Set([arrivalKey]));
  });

  test("null once the log no longer reaches back", () => {
    const at = getReadAgainVersion();
    for (let i = 0; i < 60; i++) startTitleChange({ mediaType: "movie", tmdbId: i + 1 })();
    jest.advanceTimersByTime(READ_AGAIN_MS);
    expect(titlesToReadAgainSince(at)).toBeNull();
    expect(titlesToReadAgainSince(getReadAgainVersion())).toEqual(new Set());
    expect(getServerReadAgainVersion()).toBe(0);
  });
});

describe("whenTitleWritesSettled (issue 294)", () => {
  const settled = async (p: Promise<void>) => {
    let done = false;
    void p.then(() => (done = true));
    await Promise.resolve();
    await Promise.resolve();
    return done;
  };

  test("resolves at once with no write on its way", async () => {
    expect(await settled(whenTitleWritesSettled())).toBe(true);
  });

  test("waits for every write on its way, on any title, then resolves", async () => {
    const first = startTitleChange(arrival);
    const second = startTitleChange(seriesSameId);
    const waiting = whenTitleWritesSettled();
    expect(await settled(waiting)).toBe(false);
    first();
    expect(await settled(waiting)).toBe(false);
    second();
    expect(await settled(waiting)).toBe(true);
  });
});

describe("msSinceTitleWrite (issue 294)", () => {
  test("is 0 while a write is on its way, then counts from when it settled", () => {
    const finish = startTitleChange(arrival);
    expect(msSinceTitleWrite()).toBe(0);
    finish();
    const since = msSinceTitleWrite();
    expect(since).toBeGreaterThanOrEqual(0);
    expect(since).toBeLessThan(1000);
  });
});
