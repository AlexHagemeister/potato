// public/sw.js, run as it is with the browser's side faked: what a push shows and what a tap opens.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { messageFor, payloadFor } from "./rule";

const SOURCE = readFileSync(join(import.meta.dir, "../../../public/sw.js"), "utf8");
const ORIGIN = "https://potato.example";

type Handler = (event: Record<string, unknown>) => void;

function load(windows: { focus: () => Promise<void>; navigate: (url: string) => Promise<void> }[] = []) {
  const handlers: Record<string, Handler> = {};
  const shown: [string, { tag?: string; data: { navigate?: string } }][] = [];
  const opened: string[] = [];
  const self = {
    addEventListener: (type: string, handler: Handler) => void (handlers[type] = handler),
    location: { origin: ORIGIN },
    skipWaiting: async () => {},
    registration: { showNotification: async (title: string, options: (typeof shown)[0][1]) => void shown.push([title, options]) },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async (url: string) => void opened.push(url) },
  };
  new Function("self", SOURCE)(self);
  async function fire(type: string, event: Record<string, unknown>) {
    let work: unknown;
    handlers[type]({ ...event, waitUntil: (p: unknown) => void (work = p) });
    await work;
  }
  const tap = (navigate?: string) => fire("notificationclick", { notification: { close() {}, data: { navigate } } });
  return { handlers, shown, opened, fire, tap };
}

describe("the service worker", () => {
  test("never handles fetch, so a reload is all a new version takes", () => {
    expect(Object.keys(load().handlers).sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  });
  test("shows core's message", async () => {
    const { shown, fire } = load();
    const payload = payloadFor(messageFor("friend_request", { username: "sam", name: "Sam" }), "tag", ORIGIN);
    await fire("push", { data: { json: () => JSON.parse(payload) } });
    expect(shown[0][0]).toBe("Sam sent you a friend request");
    expect(shown[0][1]).toMatchObject({ tag: "tag", data: { navigate: `${ORIGIN}/friends` } });
  });
  test("always shows something, or the browser drops the subscription", async () => {
    const { shown, fire } = load();
    await fire("push", { data: null });
    await fire("push", { data: { json: () => JSON.parse("nope") } });
    await fire("push", { data: { json: () => ({}) } });
    expect(shown.map(([title]) => title)).toEqual(Array(3).fill("Something new on Potato"));
  });
  test("a tap moves the open app, or opens it, and never leaves the app", async () => {
    const went: string[] = [];
    const open = { focus: async () => {}, navigate: async (url: string) => void went.push(url) };
    const running = load([open]);
    await running.tap(`${ORIGIN}/friends`);
    expect([went, running.opened]).toEqual([[`${ORIGIN}/friends`], []]);
    const stuck = load([{ ...open, navigate: async () => Promise.reject(new Error("closing")) }]);
    await stuck.tap(`${ORIGIN}/friends/sam`);
    expect(stuck.opened).toEqual([`${ORIGIN}/friends/sam`]);
    const closed = load();
    await closed.tap("https://evil.example/x");
    await closed.tap(undefined);
    expect(closed.opened).toEqual([ORIGIN, `${ORIGIN}/`]);
  });
});
