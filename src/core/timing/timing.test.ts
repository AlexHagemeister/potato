import { describe, expect, test } from "bun:test";
import { measure, recordDeckStats, TIMING_EVENT, timedWait } from ".";

/** A clock the test moves by hand, and a collector for the lines measure prints. */
function harness() {
  let t = 1000;
  const lines: string[] = [];
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    log: (line: string) => lines.push(line),
    lines,
  };
}

/** A promise the test settles by hand. */
function gate<T = void>() {
  let open!: (value: T) => void;
  let fail!: (err: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const KEYS = [
  "detailLookups",
  "dbMs",
  "dbQueries",
  "event",
  "listLookups",
  "ms",
  "route",
  "status",
  "threw",
  "tmdbMisses",
  "tmdbMs",
].sort();

describe("measure", () => {
  test("prints one line of JSON with a fixed event name, the fields, and nothing else", async () => {
    const h = harness();
    await measure(
      "deck",
      async () => {
        await timedWait("db", async () => h.advance(20));
        await timedWait("tmdb", async () => h.advance(100));
        recordDeckStats({ listLookups: 6, detailLookups: 20, pools: { popular: { taken: 20, enriched: 20, dealt: 20 } } });
        h.advance(5);
        return new Response("{}", { status: 200 });
      },
      { now: h.now, log: h.log, status: (r) => r.status },
    );
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0]).not.toContain("\n");
    const line = JSON.parse(h.lines[0]);
    expect(Object.keys(line).sort()).toEqual(KEYS);
    expect(line).toEqual({
      event: TIMING_EVENT,
      route: "deck",
      status: 200,
      threw: false,
      ms: 125,
      dbMs: 20,
      dbQueries: 1,
      tmdbMs: 100,
      tmdbMisses: 1,
      listLookups: 6,
      detailLookups: 20,
    });
  });

  test("carries nothing about the user: no id, email, username, session, cookie, URL, cursor, or pools", async () => {
    const h = harness();
    const secrets = ["user-123", "someone@example.com", "sess_abc", "cursor-xyz", "popular"];
    await measure(
      "shell",
      async () => {
        // The work's own values never reach the line, whatever it handles.
        await timedWait("db", async () => secrets);
        return secrets.join(" ");
      },
      { now: h.now, log: h.log },
    );
    for (const s of secrets) expect(h.lines[0]).not.toContain(s);
    const line = JSON.parse(h.lines[0]);
    for (const [key, value] of Object.entries(line)) {
      if (key === "event" || key === "route") continue;
      expect(value === null || typeof value === "number" || typeof value === "boolean").toBe(true);
    }
    expect(line.route).toBe("shell");
    expect(line.status).toBeNull();
    expect(line.listLookups).toBeNull();
    expect(line.detailLookups).toBeNull();
  });

  test("waits in parallel count their wall-clock span once, not their sum", async () => {
    const h = harness();
    await measure(
      "deck",
      async () => {
        const a = gate();
        const b = gate();
        const both = Promise.all([timedWait("db", () => a.promise), timedWait("db", () => b.promise)]);
        h.advance(30);
        a.open();
        await tick();
        h.advance(20);
        b.open();
        await both;
        // Nothing in flight: this time is not waiting.
        h.advance(50);
        await timedWait("db", async () => h.advance(10));
      },
      { now: h.now, log: h.log },
    );
    const line = JSON.parse(h.lines[0]);
    expect(line.dbQueries).toBe(3);
    expect(line.dbMs).toBe(60);
    expect(line.ms).toBe(110);
  });

  test("a throw still prints exactly one line, and the error reaches the caller", async () => {
    const h = harness();
    const boom = new Error("TMDB is down");
    const failing = measure(
      "deck",
      async () => {
        await timedWait("tmdb", async () => {
          h.advance(40);
          throw boom;
        });
      },
      { now: h.now, log: h.log, status: () => 200 },
    );
    await expect(failing).rejects.toBe(boom);
    expect(h.lines).toHaveLength(1);
    const line = JSON.parse(h.lines[0]);
    expect(line).toMatchObject({ threw: true, status: null, tmdbMs: 40, tmdbMisses: 1 });
  });

  test("two requests at once keep their own counts", async () => {
    const h = harness();
    const first = gate();
    const second = gate();
    const one = measure(
      "deck",
      async () => {
        await timedWait("db", () => first.promise);
        recordDeckStats({ listLookups: 1, detailLookups: 1, pools: {} });
      },
      { now: h.now, log: h.log },
    );
    const two = measure(
      "shell",
      async () => {
        await Promise.all([timedWait("tmdb", () => second.promise), timedWait("tmdb", async () => {}), timedWait("db", async () => {})]);
      },
      { now: h.now, log: h.log },
    );
    first.open();
    second.open();
    await Promise.all([one, two]);
    const lines = h.lines.map((l) => JSON.parse(l));
    const deck = lines.find((l) => l.route === "deck");
    const shell = lines.find((l) => l.route === "shell");
    expect(deck).toMatchObject({ dbQueries: 1, tmdbMisses: 0, listLookups: 1 });
    expect(shell).toMatchObject({ dbQueries: 1, tmdbMisses: 2, listLookups: null });
  });

  test("a wait still in flight when the work settles counts up to the end", async () => {
    const h = harness();
    const never = gate();
    await measure(
      "deck",
      async () => {
        h.advance(10);
        // Started and not awaited: the work stops waiting for it.
        void timedWait("tmdb", () => never.promise);
        h.advance(25);
      },
      { now: h.now, log: h.log },
    );
    expect(JSON.parse(h.lines[0])).toMatchObject({ ms: 35, tmdbMs: 25, tmdbMisses: 1 });
    never.open();
  });

  test("a log that throws never fails the request", async () => {
    const result = await measure("deck", async () => "served", {
      log: () => {
        throw new Error("stdout is closed");
      },
    });
    expect(result).toBe("served");
  });

  test("outside a run the hooks only pass through, and print nothing", async () => {
    expect(await timedWait("db", async () => 7)).toBe(7);
    recordDeckStats({ listLookups: 1, detailLookups: 1, pools: {} });
  });
});
