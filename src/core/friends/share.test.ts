import { describe, expect, test } from "bun:test";
import { signInReturnPath } from "../auth/return-path";
import { isInAppPath } from "../in-app-path";
import { defaultAvatar } from "../photos/rule";
import { inviterFromPath, personPath, shareMessage } from "./share";

describe("share", () => {
  test("a username's link is its page under /friends", () => {
    expect(personPath("potato_lord")).toBe("/friends/potato_lord");
  });
  test("the page is a place inside the app, and sign-in returns to it", () => {
    const path = personPath("potato_lord");
    expect(isInAppPath(path)).toBe(true);
    expect(signInReturnPath(path, "")).toBe(path);
  });
  test("the message is Alex's approved text (2026-12-03), character for character, with the link once", () => {
    const link = "https://example.test/friends/potato_lord";
    const text = shareMessage("potato_lord", link);
    expect(text).toBe(
      "po·ta·to (v.): to watch tv with the ambition of a vegetable. be my potato frand: @potato_lord 🥔 https://example.test/friends/potato_lord",
    );
    expect(text).toContain("po·ta·to");
    expect(text.split(link).length - 1).toBe(1);
  });
});

describe("the inviter a link names, for the signed-out landing", () => {
  test("a username's link names its username, lowercased as the page reads it", () => {
    expect(inviterFromPath(personPath("potato_lord"))?.username).toBe("potato_lord");
    expect(inviterFromPath("/friends/Potato_Lord")?.username).toBe("potato_lord");
    expect(inviterFromPath("/friends/alex/")?.username).toBe("alex");
  });
  test("its letter is the one the app's default avatar shows for that username", () => {
    expect(inviterFromPath("/friends/potato_lord")?.letter).toBe(defaultAvatar("potato_lord", "potato_lord").letter);
    expect(inviterFromPath("/friends/Potato_Lord")?.letter).toBe("p");
    // Leading underscores are skipped, as on every avatar in the app.
    expect(inviterFromPath("/friends/__tater")?.letter).toBe("t");
    expect(inviterFromPath("/friends/__tater")?.letter).toBe(defaultAvatar("__tater", "__tater").letter);
  });
  test("anything else names nobody", () => {
    for (const path of [
      "/",
      "/friends",
      "/friends/",
      "/lists",
      "/friends/alex/lists",
      "/x/friends/alex",
      "/friends/ab",
      `/friends/${"a".repeat(21)}`,
      "/friends/al%20ex",
      "/friends/%3Cb%3Ehi%3C%2Fb%3E",
      "/friends/<b>hi</b>",
      "/friends/<script>",
      "/friends/al.ex",
      "/friends/al ex",
      "/friends/alex?x=1",
    ]) {
      expect(inviterFromPath(path)).toBeNull();
    }
  });
});
