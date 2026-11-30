import { describe, expect, test } from "bun:test";
import { FEATURE_FLAGS } from "../flags/registry";
import { devWhatsNewNotes } from "./dev-notes";
import { isInAppPath } from "../in-app-path";
import { noteDate, noteListProblems, noteProblems, RELEASE_NOTES } from "./notes";

const GOOD = { id: "a-note", date: "2026-12-02T18:00:00Z", text: "Something changed." };
const FLAGS = ["test-flag"] as const;

describe("the notes in code", () => {
  test("every note keeps the rules: a well-formed id used once, a real date, short text, an in-app button, a known flag", () => {
    expect(noteListProblems(RELEASE_NOTES, FEATURE_FLAGS)).toEqual([]);
  });

  // A date only decides which accounts are too new for a note, so a note dated ahead (a planned time, a wrong
  // offset) would greet every new signup until then. The rule is about this list alone: the development-only
  // notes for a walk are dated ahead on purpose.
  const datedAhead = (notes: readonly { id: string; date: string }[], now: Date) =>
    notes.filter((note) => (noteDate(note.date)?.getTime() ?? Infinity) > now.getTime()).map((note) => note.id);

  test("no note is dated in the future", () => {
    expect(datedAhead(RELEASE_NOTES, new Date())).toEqual([]);
  });

  test("that check names a note dated ahead, and passes one dated now or before", () => {
    const now = new Date("2026-12-02T18:00:00Z");
    const notes = [
      { id: "before", date: "2026-12-02T17:59:59Z" },
      { id: "now", date: "2026-12-02T18:00:00Z" },
      { id: "ahead", date: "2026-12-02T18:00:01Z" },
      { id: "ahead-by-offset", date: "2026-12-02T18:00:00-08:00" },
    ];
    expect(datedAhead(notes, now)).toEqual(["ahead", "ahead-by-offset"]);
  });
});

describe("the rules a note must keep", () => {
  test("a plain note, one with a button, and one with a flag all pass", () => {
    expect(noteProblems(GOOD, FLAGS)).toEqual([]);
    expect(noteProblems({ ...GOOD, button: { label: "Set your username", path: "/profile" } }, FLAGS)).toEqual([]);
    expect(noteProblems({ ...GOOD, flag: "test-flag" }, FLAGS)).toEqual([]);
  });

  test("a bad id, date, or text is named", () => {
    for (const id of ["", "Has Capitals", "-dash", "a".repeat(61), 7]) {
      expect(noteProblems({ ...GOOD, id }, FLAGS).join()).toContain("id must");
    }
    for (const date of ["2026-12-02", "2026-12-02T18:00:00", "2026-13-02T18:00:00Z", "soon", "", undefined]) {
      expect(noteProblems({ ...GOOD, date }, FLAGS).join()).toContain("date must");
    }
    for (const text of ["", "   ", "x".repeat(281), 7]) {
      expect(noteProblems({ ...GOOD, text }, FLAGS).join()).toContain("text must");
    }
  });

  test("a flag that is not in the registry, and a field nobody knows, are named", () => {
    expect(noteProblems({ ...GOOD, flag: "no-such-flag" }, FLAGS).join()).toContain("flag must");
    expect(noteProblems({ ...GOOD, title: "Hello" }, FLAGS).join()).toContain('unknown field "title"');
    expect(noteProblems("a note", FLAGS)).toEqual(["a note must be an object"]);
  });

  test("an id used twice in one list is named", () => {
    expect(noteListProblems([GOOD, { ...GOOD, text: "Again." }], FLAGS).join()).toContain("used twice");
    expect(noteListProblems([GOOD, { ...GOOD, id: "another" }], FLAGS)).toEqual([]);
  });

  test("a date carries its offset", () => {
    expect(noteDate("2026-12-02T18:00:00Z")?.toISOString()).toBe("2026-12-02T18:00:00.000Z");
    expect(noteDate("2026-12-02T10:00:00-08:00")?.toISOString()).toBe("2026-12-02T18:00:00.000Z");
  });
});

describe("a button's path stays inside the app", () => {
  test("paths inside the app pass", () => {
    for (const path of ["/", "/profile", "/lists?list=seen", "/title/movie/603", "/profile#username", "/a.b/c", "/.well-known/x", "/v1..2"]) {
      expect(isInAppPath(path)).toBe(true);
    }
  });

  test("anything that could leave the app is refused, and so is a button that carries it", () => {
    const outside = [
      "https://example.com",
      "//example.com",
      "/\\example.com",
      "\\\\example.com",
      "javascript:alert(1)",
      "profile",
      "",
      " /profile",
      "/pro file",
      "/profile\n",
      "/a\\b",
      "/.//example.com",
      "/profile//settings",
      "/lists?next=//example.com",
      "/./profile",
      "/../profile",
      "/lists/..",
      "/lists/.",
      "/lists/../profile",
      "/..?x=1",
      "/.#top",
      `/${"a".repeat(200)}`,
      7,
      null,
    ];
    for (const path of outside) {
      expect(isInAppPath(path)).toBe(false);
      expect(noteProblems({ ...GOOD, button: { label: "Go", path } }, FLAGS).join()).toContain("button.path must");
    }
    expect(noteProblems({ ...GOOD, button: { label: "", path: "/profile" } }, FLAGS).join()).toContain("button.label must");
    expect(noteProblems({ ...GOOD, button: null }, FLAGS).join()).toContain("button must");
  });
});

describe("the development-only notes for a walk", () => {
  const DEV = "postgresql://user:pw@host.example/potato_dev";
  const json = JSON.stringify([GOOD, { ...GOOD, id: "flagged", flag: "test-flag" }]);
  const on = { nodeEnv: "development", vercelEnv: undefined, databaseUrl: DEV, notes: json };

  test("on only in development, off Vercel, on potato_dev, with the variable set", () => {
    expect(devWhatsNewNotes(on, FLAGS).notes?.map((n) => n.id)).toEqual(["a-note", "flagged"]);
    expect(devWhatsNewNotes({ ...on, nodeEnv: "production" }, FLAGS).notes).toBeNull();
    expect(devWhatsNewNotes({ ...on, nodeEnv: undefined }, FLAGS).notes).toBeNull();
    expect(devWhatsNewNotes({ ...on, vercelEnv: "preview" }, FLAGS).notes).toBeNull();
    expect(devWhatsNewNotes({ ...on, databaseUrl: "postgresql://user:pw@host.example/neondb" }, FLAGS).notes).toBeNull();
    expect(devWhatsNewNotes({ ...on, databaseUrl: undefined }, FLAGS).notes).toBeNull();
    expect(devWhatsNewNotes({ ...on, notes: undefined }, FLAGS)).toEqual({ notes: null, problems: [] });
    expect(devWhatsNewNotes({ ...on, notes: "  " }, FLAGS)).toEqual({ notes: null, problems: [] });
  });

  test("one bad note turns the whole seam off and says why", () => {
    expect(devWhatsNewNotes({ ...on, notes: "{not json" }, FLAGS)).toEqual({ notes: null, problems: ["not valid JSON"] });
    expect(devWhatsNewNotes({ ...on, notes: '{"id":"a"}' }, FLAGS).problems).toEqual(["must be a JSON list of notes"]);
    const bad = devWhatsNewNotes({ ...on, notes: JSON.stringify([GOOD, { ...GOOD, id: "b", flag: "no-such-flag" }]) }, FLAGS);
    expect(bad.notes).toBeNull();
    expect(bad.problems.join()).toContain("note 1: flag must");
  });

  test("outside development the variable's problems are not even reported", () => {
    expect(devWhatsNewNotes({ ...on, nodeEnv: "production", notes: "{not json" }, FLAGS)).toEqual({ notes: null, problems: [] });
  });
});
