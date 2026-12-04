import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LONG_AFTER_MS, LoadingCard, loadingPhase, loadingWords, WORKING_AFTER_MS } from "./loading-card";

describe("the deck's loading card", () => {
  test("quiet first, so a fast load shows no words; working before 1 s; long before 10 s", () => {
    expect(loadingPhase(0)).toBe("quiet");
    expect(loadingPhase(WORKING_AFTER_MS - 1)).toBe("quiet");
    expect(loadingPhase(WORKING_AFTER_MS)).toBe("working");
    expect(loadingPhase(LONG_AFTER_MS - 1)).toBe("working");
    expect(loadingPhase(LONG_AFTER_MS)).toBe("long");
    expect(WORKING_AFTER_MS).toBeLessThanOrEqual(1000);
    expect(LONG_AFTER_MS).toBeLessThan(10_000);
  });

  test("words for each phase, and For you names itself", () => {
    expect(loadingWords("quiet", "for_you")).toBeNull();
    expect(loadingWords("working", "popular")?.title).toBe("Digging up titles");
    expect(loadingWords("working", "for_you")?.title).toBe("Digging up picks for you");
    expect(loadingWords("long", "popular")?.note).toContain("longer than usual");
  });

  test("the server render is the quiet card: a status for screen readers, no words on show", () => {
    const html = renderToStaticMarkup(<LoadingCard mode="for_you" />);
    expect(html).toContain('data-phase="quiet"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Digging");
  });
});
