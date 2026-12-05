import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Reviews } from "./reviews";

const text = (html: string) => html.replace(/<[^>]+>/g, "|");

describe("the reviews section at the bottom of a title's screen (issue 228)", () => {
  test("shows the user's whole review, line breaks kept, under a Reviews heading", () => {
    const review = `First line.\n\nSecond paragraph, ${"long ".repeat(400)}end.`;
    const html = renderToStaticMarkup(<Reviews yours={review} />);
    expect(text(html)).toContain("Reviews");
    expect(text(html)).toContain("Your review");
    expect(html.indexOf("Reviews")).toBeLessThan(html.indexOf("Your review"));
    expect(html).toContain(review);
    expect(html).toContain("whitespace-pre-wrap");
  });

  test("review text is shown as text, never as markup", () => {
    const html = renderToStaticMarkup(<Reviews yours={"<b>bold</b> & more"} />);
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; more");
  });

  test("no review, an empty one, or only spaces: nothing at all, so no heading and no empty box", () => {
    for (const review of [null, undefined, "", "  \n "]) expect(renderToStaticMarkup(<Reviews yours={review} />)).toBe("");
  });

  test("with more boxes to come (issue 229): the section is always there, yours first, and hidden by CSS while it holds no box", () => {
    const more = <article>Bramble: 8 / 10</article>;
    const both = renderToStaticMarkup(<Reviews yours="Mine." more={more} />);
    expect(text(both).match(/Reviews/g)).toHaveLength(1);
    expect(both.indexOf("Your review")).toBeLessThan(both.indexOf("Bramble"));
    const theirs = renderToStaticMarkup(<Reviews yours={null} more={more} />);
    expect(text(theirs)).toContain("Reviews");
    expect(theirs).not.toContain("Your review");
    expect(theirs).toContain("Bramble: 8 / 10");
    // Nothing loaded yet, or nobody rated it: the section is in the page with no box, and its class hides it.
    const empty = renderToStaticMarkup(<Reviews yours={null} more={<></>} />);
    expect(empty).not.toContain("<article");
    expect(empty).toContain("[&amp;:not(:has(article))]:hidden");
  });

  test("your own stars sit in your box, the way a friend's box shows theirs (issue 329)", () => {
    const html = renderToStaticMarkup(<Reviews yours="Mine." rating={8.5} />);
    const box = html.slice(html.indexOf('data-slot="your-review"'), html.indexOf("</article>"));
    expect(box).toContain('role="img"');
    expect(box).toContain('aria-label="8.5 out of 10"');
    expect(box.indexOf("Your review")).toBeLessThan(box.indexOf("8.5 out of 10"));
    expect(box.indexOf("8.5 out of 10")).toBeLessThan(box.indexOf("Mine."));
    // No rating passed (the deck's use): the box as before, with no stars.
    expect(renderToStaticMarkup(<Reviews yours="Mine." rating={null} />)).not.toContain('role="img"');
    // A rating with no review still adds nothing: no box, no heading.
    for (const review of [null, "  "]) expect(renderToStaticMarkup(<Reviews yours={review} rating={7} />)).toBe("");
  });
});
