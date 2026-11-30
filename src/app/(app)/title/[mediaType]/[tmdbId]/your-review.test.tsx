import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Reviews } from "./your-review";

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
});
