import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JUSTWATCH_ATTRIBUTION } from "@/core/attribution";
import type { Card } from "@/core/deck-service/types";
import { CardView } from "../../../_deck/card-view";
import { YourReview } from "./your-review";

const text = (html: string) => html.replace(/<[^>]+>/g, "|");

describe("the user's own review on the card (issue 228)", () => {
  test("shows the whole review, line breaks kept", () => {
    const review = `First line.\n\nSecond paragraph, ${"long ".repeat(400)}end.`;
    const html = renderToStaticMarkup(<YourReview review={review} />);
    expect(text(html)).toContain("Your review");
    expect(html).toContain(review);
    expect(html).toContain("whitespace-pre-wrap");
  });

  test("review text is shown as text, never as markup", () => {
    const html = renderToStaticMarkup(<YourReview review={"<b>bold</b> & more"} />);
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; more");
  });

  test("no review, an empty one, or only spaces: nothing at all, so no empty box", () => {
    for (const review of [null, undefined, "", "  \n "]) expect(renderToStaticMarkup(<YourReview review={review} />)).toBe("");
  });
});

describe("the card's slot under the IMDb rating", () => {
  const card: Card = {
    mediaType: "movie",
    tmdbId: 603,
    posterUrl: null,
    title: "A Title",
    year: 1999,
    genres: [],
    runtimeMinutes: 136,
    numberOfSeasons: null,
    imdb: { kind: "rated", imdbId: "tt0133093", rating: 8.7, votes: 2000000 },
    synopsis: "A synopsis.",
    streaming: { kind: "known", country: "US", attribution: JUSTWATCH_ATTRIBUTION, providers: [], onMyServices: false, link: null },
    trailerYouTubeKey: null,
    userState: null,
  };

  test("the review sits after the IMDb rating and before the synopsis", () => {
    const html = renderToStaticMarkup(<CardView card={card} afterRating={<YourReview review="Loved it." />} />);
    const [imdb, review, synopsis] = [html.indexOf("8.7"), html.indexOf("Loved it."), html.indexOf("A synopsis.")];
    expect(imdb).toBeGreaterThan(-1);
    expect(review).toBeGreaterThan(imdb);
    expect(synopsis).toBeGreaterThan(review);
  });

  test("an empty slot adds nothing to the card", () => {
    const plain = renderToStaticMarkup(<CardView card={card} />);
    expect(renderToStaticMarkup(<CardView card={card} afterRating={<YourReview review={null} />} />)).toBe(plain);
    expect(renderToStaticMarkup(<CardView card={card} afterRating={null} />)).toBe(plain);
  });
});
