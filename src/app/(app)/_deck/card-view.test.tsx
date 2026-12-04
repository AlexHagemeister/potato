import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JUSTWATCH_ATTRIBUTION } from "@/core/attribution";
import type { Card, CardProvider, StreamingOffer } from "@/core/deck-service/types";
import { CardView, foldedStreams, offerWords, STREAM_CHIPS_SHOWN } from "./card-view";

// An offer name this client has no words for, as a newer server could send
// (the card shape check lets it through, PR 146).
const NEW_OFFER = "cinema" as StreamingOffer;

function provider(id: number, name: string, offers: StreamingOffer[], streams: boolean): CardProvider {
  return { id, name, logoUrl: null, offers, streams, isMine: false };
}

function card(providers: CardProvider[]): Card {
  return {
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
    streaming: { kind: "known", country: "US", attribution: JUSTWATCH_ATTRIBUTION, providers, onMyServices: false, link: null },
    trailerYouTubeKey: null,
    userState: null,
  };
}

const text = (html: string) => html.replace(/<[^>]+>/g, "|");

describe("offer words on the card (issue 159)", () => {
  test("known offers keep their words, in order", () => {
    expect(offerWords(["subscription", "ads", "rent", "buy", "free"])).toEqual(["Subscription", "Free with ads", "Rent", "Buy", "Free"]);
  });

  test("an unknown offer name is left out, including names on Object's prototype", () => {
    expect(offerWords(["subscription", "cinema", "buy"])).toEqual(["Subscription", "Buy"]);
    expect(offerWords(["constructor", "toString"])).toEqual([]);
  });

  test("an ordinary row still shows all its offers joined by separators", () => {
    const html = renderToStaticMarkup(
      <CardView card={card([provider(1, "Streamer", ["subscription", "ads"], true), provider(2, "Shop", ["rent", "buy"], false)])} />,
    );
    expect(html).toContain('<span class="shrink-0 text-xs text-muted">Subscription · Free with ads</span>');
    expect(text(html)).toContain("|Shop: Rent, Buy|");
  });

  test("a streaming row with an unknown offer shows no stray separator", () => {
    const html = renderToStaticMarkup(<CardView card={card([provider(1, "Streamer", ["subscription", NEW_OFFER], true)])} />);
    expect(html).toContain(">Subscription<");
    expect(html).not.toMatch(/Subscription ·|· </);
  });

  test("a streaming row whose only offer is unknown keeps its name and drops the offer line", () => {
    const html = renderToStaticMarkup(<CardView card={card([provider(1, "Streamer", [NEW_OFFER], true)])} />);
    // The name is the row's only text: no empty offer line after it.
    expect(html).toContain('<span class="truncate font-medium">Streamer</span></li>');
  });

  test("the rent-or-buy summary for screen readers skips unknown offers and drops the colon when none are left", () => {
    const html = renderToStaticMarkup(
      <CardView card={card([provider(2, "Shop", ["rent", NEW_OFFER, "buy"], false), provider(3, "Kiosk", [NEW_OFFER], false)])} />,
    );
    const t = text(html);
    expect(t).toContain("|Shop: Rent, Buy|");
    expect(t).toContain("|Kiosk|");
    expect(t).not.toContain("Kiosk:");
  });
});

describe("streaming folds behind +N more", () => {
  const mine = (id: number) => ({ ...provider(id, `Mine${id}`, ["subscription"], true), isMine: true });
  const other = (id: number) => provider(id, `Other${id}`, ["subscription"], true);

  test("a short list shows whole, with no more chip", () => {
    const list = [other(1), other(2)];
    expect(foldedStreams(list)).toEqual(list);
    expect(renderToStaticMarkup(<CardView card={card(list)} />)).not.toContain("more");
  });

  test("a long list shows the cap and counts the rest", () => {
    const list = [1, 2, 3, 4, 5, 6, 7].map(other);
    expect(foldedStreams(list).length).toBe(STREAM_CHIPS_SHOWN);
    const html = renderToStaticMarkup(<CardView card={card(list)} />);
    expect(html.replace(/<!-- -->/g, "")).toContain("+4 more");
    expect(html).not.toContain("Other4");
  });

  test("the user's own services always show, even past the cap", () => {
    const list = [mine(1), mine(2), mine(3), mine(4), mine(5), other(6)];
    expect(foldedStreams(list).map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
  });

  test("rent-or-buy past five logos folds too", () => {
    const list = [1, 2, 3, 4, 5, 6, 7].map((i) => provider(i, `Shop${i}`, ["rent"], false));
    const html = renderToStaticMarkup(<CardView card={card(list)} />);
    expect(html).toContain("Shop5");
    expect(html).not.toContain("Shop6");
    expect(html).toContain("more to rent or buy");
  });
});
