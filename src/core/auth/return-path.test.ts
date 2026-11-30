import { describe, expect, test } from "bun:test";
import { isInAppPath } from "../in-app-path";
import { SEARCH_QUERY_MAX_LENGTH } from "../search/constants";
import { RETURN_PATH_MAX_LENGTH, returnedFromFailedSignIn, signInReturnPath, withoutSignInError } from "./return-path";

describe("where sign-in returns to (issue 152)", () => {
  test("the page the visitor was on", () => {
    expect(signInReturnPath("/", "")).toBe("/");
    expect(signInReturnPath("/title/movie/603", "")).toBe("/title/movie/603");
    expect(signInReturnPath("/title/tv/1396", "")).toBe("/title/tv/1396");
    expect(signInReturnPath("/lists", "")).toBe("/lists");
    expect(signInReturnPath("/profile", "")).toBe("/profile");
    expect(signInReturnPath("/search", "")).toBe("/search");
  });

  test("the query is kept, and a lone '?' adds nothing", () => {
    expect(signInReturnPath("/lists", "?list=seen")).toBe("/lists?list=seen");
    expect(signInReturnPath("/search", "?q=blade+runner")).toBe("/search?q=blade+runner");
    expect(signInReturnPath("/search", "?q=blade%20runner")).toBe("/search?q=blade+runner");
    expect(signInReturnPath("/lists", "?")).toBe("/lists");
  });

  test("the hash is not part of it: the function is never given one, and one smuggled into the path is refused", () => {
    expect(signInReturnPath("/lists#top", "")).toBe("/");
    expect(signInReturnPath("/lists?list=seen", "")).toBe("/");
    expect(signInReturnPath("/lists", "?list=seen#top")).toBe("/lists?list=seen%23top");
  });

  test("the auth library's error fields are dropped, so a retry does not carry the last failure", () => {
    expect(signInReturnPath("/title/movie/603", "?error=access_denied")).toBe("/title/movie/603");
    expect(signInReturnPath("/lists", "?list=seen&error=access_denied&error_description=No+thanks")).toBe("/lists?list=seen");
    expect(signInReturnPath("/", "?error=state_mismatch&error=again")).toBe("/");
  });

  test("an address that could leave the app returns to the deck", () => {
    const hostile: [string, string][] = [
      ["//evil.example", ""],
      ["//evil.example/title/movie/603", ""],
      ["/\\evil.example", ""],
      ["\\\\evil.example", ""],
      ["https://evil.example", ""],
      ["https://evil.example/title/movie/603", ""],
      ["javascript:alert(1)", ""],
      ["/javascript:alert(1)//", ""],
      ["data:text/html,<script>alert(1)</script>", ""],
      ["/%2F%2Fevil.example", ""],
      ["/%2f%2fevil.example", ""],
      ["/%5Cevil.example", ""],
      ["/%5cevil.example", ""],
      ["/title/%2F%2Fevil.example/603", ""],
      ["/a/../..//evil.example", ""],
      ["/a/%2e%2e/%2E%2E/evil.example", ""],
      ["/..", ""],
      ["/./lists", ""],
      ["/lists/..", ""],
      ["/.//evil.example", ""],
      ["/title//evil.example", ""],
      ["/title/movie/603\n", ""],
      ["/title/movie/603\r\nLocation: https://evil.example", ""],
      ["/title/\tmovie", ""],
      ["/title/ movie", ""],
      ["/title/\u0085movie", ""],
      ["/title/\u0000movie", ""],
      ["title/movie/603", ""],
      ["", ""],
      ["evil.example", ""],
      ["/lists?next=//evil.example", ""],
      ["/lists#//evil.example", ""],
    ];
    for (const [pathname, search] of hostile) {
      expect(signInReturnPath(pathname, search)).toBe("/");
    }
  });

  test("a path that only looks like a host stays a path inside the app", () => {
    // One leading "/" then "@": a browser reads no host here.
    expect(signInReturnPath("/@evil.example", "")).toBe("/@evil.example");
    expect(new URL(signInReturnPath("/@evil.example", ""), "https://potato.example").origin).toBe("https://potato.example");
  });

  test("a hostile query can't leave the app either: its values come out percent-encoded", () => {
    expect(signInReturnPath("/lists", "?next=//evil.example")).toBe("/lists?next=%2F%2Fevil.example");
    expect(signInReturnPath("/lists", "?next=https://evil.example")).toBe("/lists?next=https%3A%2F%2Fevil.example");
    expect(signInReturnPath("/lists", "?a=\\evil.example&b=/../x&c=a b\n")).toBe("/lists?a=%5Cevil.example&b=%2F..%2Fx&c=a+b%0A");
    expect(signInReturnPath("/lists", "//evil.example")).toBe("/lists?%2F%2Fevil.example=");
  });

  test("a very long address returns to the deck", () => {
    expect(signInReturnPath(`/${"a".repeat(5000)}`, "")).toBe("/");
    expect(signInReturnPath("/search", `?q=${"a".repeat(5000)}`)).toBe("/");
    expect(signInReturnPath(`/${"a".repeat(RETURN_PATH_MAX_LENGTH - 1)}`, "")).toBe(`/${"a".repeat(RETURN_PATH_MAX_LENGTH - 1)}`);
    expect(signInReturnPath(`/${"a".repeat(RETURN_PATH_MAX_LENGTH)}`, "")).toBe("/");
  });

  test("the longest search the app takes survives in any script: the limit counts the encoded address", () => {
    // Nine encoded characters each.
    const cjk = "\u6620".repeat(SEARCH_QUERY_MAX_LENGTH);
    const kept = signInReturnPath("/search", `?q=${encodeURIComponent(cjk)}`);
    expect(new URLSearchParams(kept.slice("/search".length)).get("q")).toBe(cjk);
    // Twelve encoded characters per emoji, which counts as two toward the search limit.
    const emoji = "\u{1F3AC}".repeat(SEARCH_QUERY_MAX_LENGTH / 2);
    const keptEmoji = signInReturnPath("/search", `?q=${encodeURIComponent(emoji)}`);
    expect(new URLSearchParams(keptEmoji.slice("/search".length)).get("q")).toBe(emoji);
    expect(signInReturnPath("/search", "?q=%E6%98%A0%E7%94%BB+%D0%BA%D0%B8%D0%BD%D0%BE")).toBe("/search?q=%E6%98%A0%E7%94%BB+%D0%BA%D0%B8%D0%BD%D0%BE");
    expect(kept.length).toBeLessThanOrEqual(RETURN_PATH_MAX_LENGTH);
  });

  test("whatever goes in, what comes out is a path inside the app", () => {
    const inputs = ["", "/", "//", "\\", "/\\", "https://evil.example", "/ok", "/%2F", "/a/..", "javascript:1", "/x?y", "?", "#"];
    for (const pathname of inputs) {
      for (const search of inputs) {
        expect(isInAppPath(signInReturnPath(pathname, search), RETURN_PATH_MAX_LENGTH)).toBe(true);
      }
    }
    // Not strings at all (the types forbid it; the browser can't produce it).
    expect(signInReturnPath(undefined as unknown as string, null as unknown as string)).toBe("/");
  });
});

describe("coming back from a sign-in that did not finish (issue 18)", () => {
  test("the auth library's error field in the address says so", () => {
    expect(returnedFromFailedSignIn("?error=access_denied")).toBe(true);
    expect(returnedFromFailedSignIn("?list=seen&error=state_mismatch&error_description=x")).toBe(true);
    expect(returnedFromFailedSignIn("?error=")).toBe(true);
    expect(returnedFromFailedSignIn("")).toBe(false);
    expect(returnedFromFailedSignIn("?list=seen")).toBe(false);
    expect(returnedFromFailedSignIn("?errors=1")).toBe(false);
  });

  test("the address bar loses the error fields once the failure has been shown, and keeps the rest", () => {
    expect(withoutSignInError("/title/movie/603", "?error=access_denied", "")).toBe("/title/movie/603");
    expect(withoutSignInError("/lists", "?list=seen&error=x&error_description=No+thanks", "#top")).toBe("/lists?list=seen#top");
    expect(withoutSignInError("/", "?error_description=x", "")).toBe("/");
    expect(withoutSignInError("/lists", "?list=seen", "")).toBeNull();
    expect(withoutSignInError("/", "", "")).toBeNull();
  });
});
