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

  test("the server render is quiet for screen readers, with the backs and caption held back by the CSS delay", () => {
    const html = renderToStaticMarkup(<LoadingCard mode="for_you" />);
    expect(html).toContain('data-phase="quiet"');
    expect(html).toMatch(/<p role="status"[^>]*>Loading<\/p>/);
    // In the HTML from the start, so they can show before hydration, but only inside `.loading-delayed`.
    const delayed = html.slice(html.indexOf('class="loading-delayed'));
    expect(delayed).toContain('class="loading-stage loading-deal"');
    expect(delayed).toMatch(/class="loading-caption-title">Dealing picks for you<span class="loading-dots">/);
    expect(html.match(/class="card-back loading-back"/g)).toHaveLength(3);
    expect(html).not.toContain("Still dealing");
    expect(html).not.toContain("…</div>");
  });

  test("Discover riffles and For you deals", () => {
    const html = renderToStaticMarkup(<LoadingCard mode="popular" />);
    expect(html).toContain('class="loading-stage loading-riffle"');
    expect(html).toContain(">Shuffling the deck<");
  });

  test("each reel's gradient and mask ids are unique, also across two cards on one page", () => {
    const html = renderToStaticMarkup(
      <>
        <LoadingCard mode="popular" />
        <LoadingCard mode="for_you" />
      </>,
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2 * 3 * 3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z0-9-]+$/);
    for (const [, ref] of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(ref);
  });
});
