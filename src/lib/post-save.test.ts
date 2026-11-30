import { afterEach, describe, expect, test } from "bun:test";
import { REVIEW_MAX_LENGTH } from "@/core/library/types";
import { fitsKeepalive, KEEPALIVE_BUDGET_BYTES, postSave } from "./post-save";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Sent {
  url: string;
  init: RequestInit;
  answer: (response: Response) => void;
  fail: (err: unknown) => void;
}

/** A fetch whose answers the test releases by hand. */
function stubFetch(): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      sent.push({ url: String(input), init: init ?? {}, answer: resolve, fail: reject });
    })) as typeof fetch;
  return sent;
}

describe("fitsKeepalive", () => {
  test("a body fits while it and the bodies on their way stay inside the budget", () => {
    expect(fitsKeepalive(0, 200)).toBe(true);
    expect(fitsKeepalive(0, KEEPALIVE_BUDGET_BYTES)).toBe(true);
    expect(fitsKeepalive(0, KEEPALIVE_BUDGET_BYTES + 1)).toBe(false);
    expect(fitsKeepalive(KEEPALIVE_BUDGET_BYTES - 100, 100)).toBe(true);
    expect(fitsKeepalive(KEEPALIVE_BUDGET_BYTES - 100, 101)).toBe(false);
  });

  test("the budget is under the browsers' 64 KiB cap", () => {
    expect(KEEPALIVE_BUDGET_BYTES).toBeLessThan(64 * 1024);
  });
});

describe("postSave", () => {
  test("sends JSON with keepalive, inside the call, and resolves with the parsed answer", async () => {
    const sent = stubFetch();
    const pending = postSave("/api/deck/sort", { kind: "pass" });
    // No tick has passed: the request has left.
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/deck/sort");
    expect(sent[0].init.method).toBe("POST");
    expect(sent[0].init.keepalive).toBe(true);
    expect(sent[0].init.body).toBe('{"kind":"pass"}');
    expect(new Headers(sent[0].init.headers).get("content-type")).toBe("application/json");
    expect(sent[0].init.signal).toBeInstanceOf(AbortSignal);
    sent[0].answer(Response.json({ ok: true }));
    expect(await pending).toEqual({ ok: true });
  });

  test("a refusal's body is still the answer, whatever the status", async () => {
    const sent = stubFetch();
    const pending = postSave("/api/deck/sort", {});
    sent[0].answer(Response.json({ ok: false, error: "Couldn't save. Try again." }, { status: 403 }));
    expect(await pending).toEqual({ ok: false, error: "Couldn't save. Try again." });
  });

  test("never rejects: a dropped connection or a reply that is not JSON resolves as undefined", async () => {
    const sent = stubFetch();
    const dropped = postSave("/api/deck/sort", {});
    sent[0].fail(new TypeError("Failed to fetch"));
    expect(await dropped).toBeUndefined();
    const html = postSave("/api/deck/sort", {});
    sent[1].answer(new Response("<html>502</html>", { status: 502 }));
    expect(await html).toBeUndefined();
  });

  test("a review of the longest length, in characters that take three bytes each, fits keepalive on its own", async () => {
    const sent = stubFetch();
    const review = "日".repeat(REVIEW_MAX_LENGTH);
    const pending = postSave("/api/deck/seen", { title: { mediaType: "movie", tmdbId: 1 }, rating: 8, review });
    expect(sent[0].init.keepalive).toBe(true);
    sent[0].answer(Response.json({ ok: true }));
    await pending;
  });

  test("a body that would pass the cap beside the ones on their way is sent as a plain request", async () => {
    const sent = stubFetch();
    const review = "日".repeat(REVIEW_MAX_LENGTH);
    const first = postSave("/api/deck/seen", { review });
    // An edit carries the new review and the one it replaces: over the budget by itself.
    const edit = postSave("/api/lists/rating", { review, shown: { review } });
    // A second long save while the first is on its way: together they would pass the cap.
    const second = postSave("/api/deck/seen", { review });
    // A small save still fits beside the first.
    const small = postSave("/api/deck/sort", { kind: "pass" });
    expect(sent.map((s) => s.init.keepalive)).toEqual([true, false, false, true]);
    // The plain requests are sent all the same, with the same body.
    expect(String(sent[1].init.body).length).toBeGreaterThan(2 * REVIEW_MAX_LENGTH);
    for (const s of sent) s.answer(Response.json({ ok: true }));
    await Promise.all([first, edit, second, small]);
  });

  test("once a keepalive save has ended, its bytes are free again, whether it was answered or dropped", async () => {
    const sent = stubFetch();
    const review = "日".repeat(REVIEW_MAX_LENGTH);
    const first = postSave("/api/deck/seen", { review });
    sent[0].fail(new TypeError("Failed to fetch"));
    await first;
    const second = postSave("/api/deck/seen", { review });
    expect(sent[1].init.keepalive).toBe(true);
    sent[1].answer(Response.json({ ok: true }));
    await second;
    const third = postSave("/api/deck/seen", { review });
    expect(sent[2].init.keepalive).toBe(true);
    sent[2].answer(Response.json({ ok: true }));
    await third;
  });
});
