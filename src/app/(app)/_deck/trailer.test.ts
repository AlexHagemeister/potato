import { describe, expect, test } from "bun:test";
import { trailerEmbedUrl } from "./trailer";

describe("trailerEmbedUrl", () => {
  test("starts at once, muted and inline, on the privacy-enhanced host", () => {
    const url = new URL(trailerEmbedUrl("dQw4w9WgXcQ"));
    expect(url.origin).toBe("https://www.youtube-nocookie.com");
    expect(url.pathname).toBe("/embed/dQw4w9WgXcQ");
    // Unmuted, iOS refuses to start a frame made by the tap (#41).
    expect(url.searchParams.get("autoplay")).toBe("1");
    expect(url.searchParams.get("mute")).toBe("1");
    expect(url.searchParams.get("playsinline")).toBe("1");
    expect(url.searchParams.get("rel")).toBe("0");
  });

  test("a key can't break out of the path", () => {
    const url = new URL(trailerEmbedUrl("a/b?mute=0"));
    expect(url.pathname).toBe("/embed/a%2Fb%3Fmute%3D0");
    expect(url.searchParams.getAll("mute")).toEqual(["1"]);
  });
});
