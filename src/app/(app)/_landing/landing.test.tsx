import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import { CHOICES, choiceLine, DEALT_TITLES, FRIENDS, FRIENDS_HEADING, NOTE, PHONE_LINE, TAGLINE } from "./copy";
import { Landing } from "./landing";
import { qrModules } from "./phone-code";

const html = renderToStaticMarkup(<Landing signIn={<button type="button">Sign in with Google</button>} />);
const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");

describe("landing page (issue 145)", () => {
  test("says what Potato is, in the words Alex approved, and nothing more", () => {
    expect(TAGLINE).toBe("Build your watchlist, rate and review.");
    expect(text).toContain(TAGLINE);
    expect(text).not.toContain("Decide what to watch");
    expect(text).not.toMatch(/one tap per card/i);
  });

  test("a Beta tag sits beside the name, as text and once (issue 254)", () => {
    expect(html).toMatch(/>Potato<\/h1><span data-slot="beta-tag"[^>]*>Beta<\/span>/);
    expect(html.match(/data-slot="beta-tag"/g)).toHaveLength(1);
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

  test("no pricing or sign-up pitch, beyond Alex's own note", () => {
    expect(text.replace(NOTE, "")).not.toMatch(/\bfree\b|pric|sign up|\$\d/i);
  });

  test("Alex's note sits under the headline, in his words exactly, before sign-in, the deck and Friends", () => {
    expect(NOTE).toBe(
      "Hi. Welcome to Potato. I built this for myself because other apps didn't do it for me. But, I started sharing with friends and it's now becoming a thing. So I've opened it up for public beta for free. Enjoy.",
    );
    expect(text).toContain(NOTE);
    expect(text.match(new RegExp(NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);
    const note = html.indexOf('data-slot="note"');
    expect(note).toBeGreaterThan(html.indexOf(TAGLINE));
    // The wide window's sign-in comes right after the header; the deck and Friends after that.
    expect(note).toBeLessThan(html.indexOf("Sign in with Google"));
    expect(note).toBeLessThan(html.indexOf('class="landing-table"'));
    expect(note).toBeLessThan(html.indexOf(FRIENDS_HEADING, html.indexOf("landing-friends")));
    // Inside the header with the headline: no heading of its own.
    expect(html.slice(html.indexOf("<header"), html.indexOf("</header>"))).toContain(NOTE.replace(/'/g, "&#x27;"));
  });
});

describe("the code for opening Potato on a phone", () => {
  const link = "https://potato.example/friends/potato_lord?x=1";
  const withLink = renderToStaticMarkup(<Landing signIn={null} phoneLink={link} />);
  const slot = (page: string) => page.slice(page.indexOf('data-slot="phone-code"'), page.indexOf(PHONE_LINE) + PHONE_LINE.length);

  test("says Alex's line, and shows only on a computer", () => {
    expect(PHONE_LINE).toBe("Potato is made for your phone. Scan to open it there.");
    expect(text).toContain(PHONE_LINE);
    // Hidden unless the `computer:` variant (a wide window with a mouse or trackpad) shows it.
    expect(html).toMatch(/data-slot="phone-code" class="relative hidden [^"]*computer:flex/);
  });

  test("the server's HTML holds the tile and the line, and no code until the browser gives it the address", () => {
    expect(slot(html)).not.toContain("<svg");
    expect(slot(withLink)).toContain(`data-link="${link.replace(/&/g, "&amp;")}"`);
  });

  test("the drawing is hidden from screen readers, and adds no words, control or image", () => {
    expect(slot(withLink)).toMatch(/<svg aria-hidden="true"/);
    expect(slot(withLink)).not.toMatch(/aria-label|<title|alt=/);
    expect(withLink.match(/<button/g)).toBeNull();
    expect([...withLink.matchAll(/<img/g)].length).toBe(1);
  });

  test("the code decodes to the address it was given, a shared link's included", () => {
    for (const address of ["https://potato.example/", link, "https://potato.example/title/movie/603?from=share"]) {
      expect(decode(qrModules(address))).toBe(address);
    }
  });

  test("the drawn path is the code a decoder reads", () => {
    const { size, path } = qrModules(link);
    const drawn = [...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)];
    expect(drawn.length).toBeGreaterThan(size);
    expect(path.replace(/M\d+ \d+h1v1h-1z/g, "")).toBe("");
  });
});

/** Draws the modules four pixels each, dark on white with a four-module quiet zone, and reads them back. */
function decode({ size, path }: { size: number; path: string }): string | null {
  const scale = 4;
  const quiet = 4;
  const side = (size + 2 * quiet) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const i = (((Number(y) + quiet) * scale + dy) * side + (Number(x) + quiet) * scale + dx) * 4;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
      }
    }
  }
  return jsQR(pixels, side, side, { inversionAttempts: "dontInvert" })?.data ?? null;
}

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
