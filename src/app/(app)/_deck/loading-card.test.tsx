import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LONG_AFTER_MS, LoadingCard, loadingWords, WORKING_AFTER_MS } from "./loading-card";

describe("the deck's loading card", () => {
  test("words come at about 1 s, and the long message before 10 s (DESIGN-PRINCIPLES.md, response time)", () => {
    expect(WORKING_AFTER_MS).toBeLessThanOrEqual(1000);
    expect(LONG_AFTER_MS).toBeGreaterThan(WORKING_AFTER_MS);
    expect(LONG_AFTER_MS).toBeLessThan(10_000);
  });

  test("words for each phase, and For you names itself", () => {
    expect(loadingWords("quiet", "for_you")).toBeNull();
    expect(loadingWords("working", "popular")?.title).toBe("Shuffling the deck");
    expect(loadingWords("working", "for_you")?.title).toBe("Dealing picks for you");
    expect(loadingWords("long", "for_you")).toEqual({ title: "Still dealing", note: "This deck is taking a moment." });
  });

  test("the server render is the quiet card: a status for screen readers, no words on show", () => {
    const html = renderToStaticMarkup(<LoadingCard mode="for_you" />);
    expect(html).toContain('data-phase="quiet"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Dealing");
    expect(html).not.toContain("Shuffling");
  });
});
