import { describe, expect, test } from "bun:test";
import { isPushEndpoint, type PushOutcome, type PushSubscriptionKeys } from "../push";
import { fail, ok } from "../result";
import { askDue, askTurn } from "./ask-show";
import { createNotifications, type NotificationStore } from "./notifications";
import { messageFor, payloadFor, readSubscription } from "./rule";

const P256DH = "B".repeat(87);
const AUTH = "a".repeat(22);
const APPLE = "https://web.push.apple.com/QAbc";
const device = (endpoint = APPLE): PushSubscriptionKeys => ({ endpoint, p256dh: P256DH, auth: AUTH });
const input = (endpoint = APPLE) => ({ endpoint, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } });

describe("push addresses", () => {
  test.each([
    APPLE,
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-by3p.notify.windows.com/w/?token=abc",
  ])("takes %s", (url) => expect(isPushEndpoint(url)).toBe(true));
  test.each([
    "http://web.push.apple.com/x",
    "https://web.push.apple.com:8443/x",
    "https://user:pw@web.push.apple.com/x",
    "https://web.push.apple.com.evil.example/x",
    "https://evilpush.apple.com/x",
    "https://fcm.googleapis.com.evil.example/x",
    "https://169.254.169.254/latest",
    "https://localhost/x",
    "not a url",
  ])("refuses %s", (url) => expect(isPushEndpoint(url)).toBe(false));
});

describe("a subscription from the browser", () => {
  test("keeps only the fields it needs", () => expect(readSubscription(input())).toEqual(device()));
  test.each([
    null,
    "x",
    {},
    { endpoint: APPLE },
    { endpoint: APPLE, keys: { p256dh: P256DH } },
    { endpoint: APPLE, keys: { p256dh: "short", auth: AUTH } },
    { endpoint: APPLE, keys: { p256dh: P256DH, auth: "with space" } },
    { endpoint: `${APPLE}${"x".repeat(1100)}`, keys: { p256dh: P256DH, auth: AUTH } },
    input("https://example.com/x"),
  ] as unknown[])("refuses %j", (bad) => expect(readSubscription(bad)).toBeNull());
});

describe("the message", () => {
  test("names the person and opens the right screen", () => {
    const sam = { username: "sam", name: "Sam" };
    expect(messageFor("friend_request", sam)).toEqual({ title: "Sam sent you a friend request", path: "/friends" });
    expect(messageFor("friend_accepted", sam)).toEqual({ title: "Sam accepted your friend request", path: "/friends/sam" });
  });
  test("is a declarative push message with a whole URL", () => {
    expect(JSON.parse(payloadFor({ title: "Hi", path: "/friends" }, "t", "https://potato.example"))).toEqual({
      web_push: 8030,
      notification: { title: "Hi", navigate: "https://potato.example/friends", tag: "t" },
    });
  });
});

function setup({ flagOn = true, origin = "https://potato.example" as string | null, outcome = "sent" as PushOutcome | Error } = {}) {
  const calls: string[] = [];
  const sent: { to: string; payload: string }[] = [];
  const dropped: string[] = [];
  const devices = [device(), device(`${APPLE}2`)];
  const store: NotificationStore = {
    readEnabled: async (id) => (id === "ghost" ? null : true),
    writeEnabled: async (id, enabled) => {
      calls.push(`write ${id} ${enabled}`);
      return id === "ghost" ? "unknown_user" : "saved";
    },
    saveDevice: async (id, d) => {
      calls.push(`save ${id} ${d.endpoint}`);
      return "saved";
    },
    removeDevice: async (id, endpoint) => void calls.push(`remove ${id} ${endpoint}`),
    dropDevice: async (d) => void dropped.push(d.endpoint),
    claim: async (e) => {
      calls.push(`claim ${e.kind}`);
      return { actor: { username: "sam", name: "Sam" }, devices };
    },
  };
  const n = createNotifications({
    store,
    sender: {
      send: async (to, payload) => {
        if (outcome instanceof Error) throw outcome;
        sent.push({ to: to.endpoint, payload });
        return outcome;
      },
    },
    requireOn: async () => (flagOn ? ok(null) : fail({ code: "feature_off" })),
    origin: () => origin,
  });
  return { n, calls, sent, dropped };
}

const EVENT = { kind: "friend_request", to: "b", from: "a" } as const;

describe("telling someone", () => {
  test("sends to each of their devices", async () => {
    const { n, sent } = setup();
    await n.notify(EVENT);
    expect(sent.map((s) => s.to)).toEqual([APPLE, `${APPLE}2`]);
    expect(JSON.parse(sent[0].payload).notification.title).toBe("Sam sent you a friend request");
  });
  test("claims and sends nothing with the flag off for them, no address for the app, or themselves", async () => {
    for (const s of [setup({ flagOn: false }), setup({ origin: null })]) {
      await s.n.notify(EVENT);
      expect([s.calls, s.sent]).toEqual([[], []]);
    }
    const self = setup();
    await self.n.notify({ ...EVENT, from: "b" });
    expect(self.calls).toEqual([]);
  });
  test("drops a device that is gone, and keeps one that failed", async () => {
    const gone = setup({ outcome: "gone" });
    await gone.n.notify(EVENT);
    expect(gone.dropped).toHaveLength(2);
    const failed = setup({ outcome: "failed" });
    await failed.n.notify(EVENT);
    expect(failed.dropped).toEqual([]);
  });
  test("never throws", async () => {
    const error = console.error;
    console.error = () => {};
    try {
      await setup({ outcome: new Error("down") }).n.notify(EVENT);
    } finally {
      console.error = error;
    }
  });
});

describe("the setting and the devices", () => {
  test("every call but a removal is refused with the flag off", async () => {
    const { n, calls } = setup({ flagOn: false });
    const off = { ok: false, error: { code: "feature_off" } } as const;
    expect(await n.getNotificationSettings("a")).toEqual(off);
    expect(await n.setNotificationsEnabled("a", false)).toEqual(off);
    expect(await n.saveDevice("a", input())).toEqual(off);
    expect(calls).toEqual([]);
    expect(await n.removeDevice("a", APPLE)).toEqual(ok(null));
  });
  test("refuses bad input before writing", async () => {
    const { n, calls } = setup();
    expect(await n.setNotificationsEnabled("a", "yes")).toEqual(fail({ code: "invalid_notifications" }));
    expect(await n.saveDevice("a", input("https://example.com/x"))).toEqual(fail({ code: "invalid_device" }));
    expect(await n.removeDevice("a", 5)).toEqual(fail({ code: "invalid_device" }));
    expect(await n.setNotificationsEnabled("", true)).toEqual(fail({ code: "invalid_user" }));
    expect(calls).toEqual([]);
    expect(await n.setNotificationsEnabled("ghost", true)).toEqual(fail({ code: "unknown_user" }));
  });
});

describe("asking a device", () => {
  const due = { standalone: true, permission: "default", asked: false } as const;
  test("only a home-screen app that was never asked", () => {
    expect(askDue(due)).toBe(true);
    expect(askDue({ ...due, standalone: false })).toBe(false);
    expect(askDue({ ...due, permission: "granted" })).toBe(false);
    expect(askDue({ ...due, permission: "denied" })).toBe(false);
    expect(askDue({ ...due, permission: null })).toBe(false);
    expect(askDue({ ...due, asked: true })).toBe(false);
    expect(askDue({ ...due, asked: null })).toBe(false);
  });
  test("last in line, and not on a start with the first-run hints", () => {
    const clear = { installChecked: true, layerPending: false, hintsRunning: false };
    expect(askTurn(clear)).toBe("show");
    expect(askTurn({ ...clear, installChecked: false })).toBe("wait");
    expect(askTurn({ ...clear, layerPending: true })).toBe("wait");
    expect(askTurn({ ...clear, hintsRunning: true })).toBe("skip");
  });
});
