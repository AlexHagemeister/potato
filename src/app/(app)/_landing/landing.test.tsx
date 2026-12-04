import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { CHOICES, choiceLine, DEALT_TITLES, FRIENDS, FRIENDS_HEADING, TAGLINE } from "./copy";
import { Landing } from "./landing";

const html = renderToStaticMarkup(<Landing signIn={<button type="button">Sign in with Google</button>} />);
const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");

describe("landing page (issue 145)", () => {
  test("says what Potato is, in the words Alex approved, and nothing more", () => {
    expect(TAGLINE).toBe("Build your watchlist, rate and review.");
    expect(text).toContain(TAGLINE);
    expect(text).not.toContain("Decide what to watch");
    expect(text).not.toMatch(/one tap per card/i);
  });

  test("names the four choices in the deck's order, each with a few words", () => {
    expect(CHOICES.map((c) => c.label)).toEqual(["Pass", "Skip", "Watchlist", "Seen it"]);
    for (const c of CHOICES) {
      expect(text).toContain(c.label);
      expect(text).toContain(choiceLine(c));
      expect(c.words.split(" ").length).toBeLessThanOrEqual(12);
    }
  });

  test("highlights Friends, in the words Alex approved", () => {
    expect(FRIENDS_HEADING).toBe("Friends");
    expect(FRIENDS).toBe("See the titles on both your Watchlists and snoop on their ratings and reviews.");
    expect(text).toContain(FRIENDS_HEADING);
    expect(text).toContain(FRIENDS);
  });

  test("a screen reader gets each button's line, and the moving deck is hidden from it", () => {
    const list = html.slice(html.indexOf('<ul class="sr-only'), html.indexOf("</ul>"));
    for (const c of CHOICES) expect(list).toContain(choiceLine(c));
    expect(html).toContain('<div aria-hidden="true" class="landing-table">');
  });

  test("the server HTML is the deck's first still frame: Saltlight face up, Watchlist lit, its line under the buttons", () => {
    const table = html.slice(html.indexOf('class="landing-table"'), html.indexOf('class="landing-choice"'));
    expect(table.match(/class="landing-card"/g)).toHaveLength(3);
    expect(table.match(/class="card-back landing-face landing-back"/g)).toHaveLength(3);
    // Back to front in the markup, so the top card (Saltlight, the last one) paints on top and is the one turned over.
    const transforms = [...table.matchAll(/style="transform:([^"]+)"/g)].map((m) => m[1]);
    expect(transforms).toHaveLength(3);
    expect(transforms[0]).toContain("rotateY(0deg)");
    expect(transforms[1]).toContain("rotateY(0deg)");
    expect(transforms[2]).toContain("rotateY(180deg)");
    expect(table.lastIndexOf(DEALT_TITLES[0].title)).toBeGreaterThan(table.lastIndexOf(DEALT_TITLES[2].title));
    expect(html.match(/data-on=""/g)).toHaveLength(1);
    const lit = html.slice(html.indexOf('data-on=""'));
    expect(lit.indexOf("Watchlist")).toBeLessThan(lit.indexOf("Seen it"));
    expect(lit.indexOf("Watchlist")).toBeGreaterThan(-1);
    expect(choiceLine(CHOICES[2])).toBe("Watchlist: you want to watch it.");
    expect(html).toContain(`class="landing-line-words">${choiceLine(CHOICES[2])}<`);
  });

  test("every reel's gradient and mask ids are unique, and every url() points at one", () => {
    const ids = [...html.matchAll(/ id="([^"]+-(?:gold|coil|reel))"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(3 * 3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, ref] of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(ref);
  });

  test("the dealt titles are invented, with no Example badge", () => {
    expect(DEALT_TITLES.map((t) => t.title)).toEqual(["Saltlight", "The Long Field", "Night Ferry"]);
    expect(text).not.toMatch(/\bExample\b/);
  });

  test("the sign-in slot is rendered, and it is the only control", () => {
    expect(text).toContain("Sign in with Google");
    // Two copies of the slot (phone row and wide-window hero); CSS shows one.
    expect(html.match(/<button/g)?.length).toBe(2);
    expect(html).not.toMatch(/<a\s|<input|tabindex/i);
  });

  test("ships no poster: the only image is the app's own icon", () => {
    const images = [...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    expect(images).toEqual(["/icons/icon-192.png"]);
  });

  test("shows nothing from TMDB or IMDb, so no attribution is owed here", () => {
    expect(html).not.toMatch(/tmdb\.org|themoviedb|imdb\.com|justwatch/i);
    // The example card's score is invented, so it carries a plain star, never IMDb's name.
    expect(text).not.toMatch(/imdb/i);
  });

  test("no pricing or sign-up pitch", () => {
    expect(text).not.toMatch(/\bfree\b|pric|sign up|\$\d/i);
  });
});

describe("a friend's shared link (the inviter line)", () => {
  const invited = renderToStaticMarkup(<Landing signIn={<button type="button">Sign in with Google</button>} inviter={{ username: "potato_lord", letter: "p" }} />);

  test("names the username it is given, above the pitch", () => {
    expect(invited).toContain("@potato_lord invited you to Potato");
    expect(invited.indexOf("invited you")).toBeLessThan(invited.indexOf(TAGLINE));
  });

  test("adds no control, link, or image", () => {
    expect(invited.match(/<button/g)?.length).toBe(2);
    expect(invited).not.toMatch(/<a\s|<input|tabindex/i);
    expect([...invited.matchAll(/<img/g)].length).toBe(1);
  });

  test("without one, the page says nothing about an invite", () => {
    expect(html).not.toContain("invited you");
    expect(html).not.toContain('data-slot="invite"');
  });

  test("whatever it is given is text, never markup", () => {
    const odd = renderToStaticMarkup(<Landing signIn={null} inviter={{ username: "<b>x</b>", letter: "<" }} />);
    expect(odd).not.toContain("<b>x</b>");
  });
});

describe("landing files stay static", () => {
  test("nothing under _landing imports the database, core, the auth client, or TMDB", () => {
    const dir = import.meta.dir;
    for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source).not.toMatch(/from\s+["'](@\/db|@\/core|@\/lib|.*auth)/);
    }
  });
});
