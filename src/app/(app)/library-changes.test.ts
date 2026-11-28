import { describe, expect, test } from "bun:test";
import {
  getChangeVersion,
  getPendingTitles,
  getServerPendingTitles,
  noteTitleChange,
  startTitleChange,
  subscribeTitleChanges,
  titlesChangedSince,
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
