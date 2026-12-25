import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { FriendSettings } from "@/core/friends/friends";
import { SAVE_COUNT_COOKIE, saveCount } from "./save-count";
import { newest, saveInOrder, type Rendered } from "./saved-answers";

// The server's row, a cookie jar, and saves that answer when the test says so.
let row: FriendSettings;
let jar: string;
let user = 0;
let me: string;
beforeAll(() => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      get cookie() {
        return jar;
      },
      set cookie(text: string) {
        jar = `other=1; ${text.split(";")[0]}`;
      },
    },
  });
});
afterAll(() => {
  Reflect.deleteProperty(globalThis, "document");
});
beforeEach(() => {
  jar ??= "other=1";
  me = `user-${++user}`; // the module keeps its answers for the page load, so each test is its own user
  row = { username: null, displayName: "Old", googleName: "G", customName: true, findableByName: true, photo: null };
});

/** A page asked for now, and read now. */
function render(userId = me): Rendered<FriendSettings> {
  const cookie = jar.split("; ").find((c) => c.startsWith(`${SAVE_COUNT_COOKIE}=`))?.split("=")[1];
  return { userId, saves: saveCount(cookie), value: { ...row } };
}

/** A save that writes when it is sent and answers when released. */
function change(fields: Partial<FriendSettings>) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let sent = false;
  const done = saveInOrder("friends", async () => {
    sent = true;
    row = { ...row, ...fields };
    const value = { ...row };
    await gate;
    return { ok: true, value: { userId: me, value } };
  });
  return { done, release, sent: () => sent };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const shown = (rendered: Rendered<FriendSettings>) => newest("friends", rendered);

describe("Profile's saved answers against the pages the router keeps (issue 358)", () => {
  test("with nothing saved, the render shows", () => {
    expect(shown(render()).findableByName).toBe(true);
  });

  test("two saves: the later one shows, on the page both were made on", async () => {
    const page = render();
    for (const findableByName of [false, true, false]) {
      const s = change({ findableByName });
      s.release();
      await s.done;
      expect(shown(page).findableByName).toBe(findableByName);
    }
  });

  test("a save beats the page it was made on, and one asked for before its answer that comes later", async () => {
    const page = render();
    const before = render();
    const s = change({ findableByName: false });
    s.release();
    await s.done;
    expect(shown(page).findableByName).toBe(false);
    expect(shown(before).findableByName).toBe(false);
  });

  test("a save waits for the one before it, so answers can't come in the reverse order", async () => {
    const page = render();
    const off = change({ findableByName: false });
    const on = change({ findableByName: true });
    on.release();
    await settle();
    expect([off.sent(), on.sent()]).toEqual([true, false]);
    off.release();
    await Promise.all([off.done, on.done]);
    expect(shown(page).findableByName).toBe(true);
    expect(row.findableByName).toBe(true);
  });

  test("the name and the switch saved together: neither answer puts the other back", async () => {
    const page = render();
    const name = change({ displayName: "New" });
    const off = change({ findableByName: false });
    off.release();
    name.release();
    await Promise.all([name.done, off.done]);
    expect(shown(page)).toMatchObject({ displayName: "New", findableByName: false });
  });

  test("a change from another device shows on the first page asked for after the save's answer", async () => {
    const s = change({ findableByName: false });
    s.release();
    await s.done;
    row = { ...row, findableByName: true };
    expect(shown(render()).findableByName).toBe(true);
  });

  test("the count goes on from another tab's", async () => {
    jar = `${SAVE_COUNT_COOKIE}=5000`;
    const page = render();
    const s = change({ findableByName: false });
    s.release();
    await s.done;
    expect(shown(page).findableByName).toBe(false);
    expect(render().saves).toBe(5001);
  });

  test("a failed or refused save changes nothing and doesn't hold up the next", async () => {
    const page = render();
    await expect(saveInOrder("friends", () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    expect(await saveInOrder("friends", async () => ({ ok: false, error: "no" }))).toEqual({ ok: false, error: "no" });
    expect(shown(page).findableByName).toBe(true);
    const s = change({ findableByName: false });
    s.release();
    await s.done;
    expect(shown(page).findableByName).toBe(false);
  });

  test("another user's saved answer never shows", async () => {
    const page = render("someone-else");
    const s = change({ displayName: "Mine" });
    s.release();
    await s.done;
    expect(shown(page).displayName).toBe("Old");
  });
});

test("saveCount: a cookie that is not a count is 0", () => {
  expect([undefined, "", "x", "-1", "1.5", "7"].map(saveCount)).toEqual([0, 0, 0, 0, 0, 7]);
});
