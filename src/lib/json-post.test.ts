import { describe, expect, test } from "bun:test";
import { MAX_FEEDBACK_LENGTH, MAX_SCREEN_LENGTH } from "@/core/feedback/rule";
import { REVIEW_MAX_LENGTH } from "@/core/library/types";
import { FEEDBACK_BODY_LIMIT, handleJsonPost, JSON_BODY_LIMIT, jsonPostRefusal, REVIEW_BODY_LIMIT } from "./json-post";

const REFUSED = { ok: false, error: "no" };

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/deck/sort", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", ...headers },
    body,
  });
}

/** A handler that records what it was given. */
function recorder() {
  const calls: Record<string, unknown>[] = [];
  const handle = async (fields: Record<string, unknown>) => {
    calls.push(fields);
    return { ok: true, error: "" };
  };
  return { calls, handle };
}

describe("jsonPostRefusal", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  test("lets a same-origin JSON request through", () => {
    expect(jsonPostRefusal(h({ "content-type": "application/json", "sec-fetch-site": "same-origin" }))).toBeNull();
    expect(jsonPostRefusal(h({ "content-type": "application/json; charset=utf-8" }))).toBeNull();
  });
  test("refuses a cross-site or same-site request", () => {
    expect(jsonPostRefusal(h({ "content-type": "application/json", "sec-fetch-site": "cross-site" }))).toBe(403);
    expect(jsonPostRefusal(h({ "content-type": "application/json", "sec-fetch-site": "same-site" }))).toBe(403);
  });
  test("refuses a body not sent as JSON", () => {
    expect(jsonPostRefusal(h({ "content-type": "text/plain" }))).toBe(415);
    expect(jsonPostRefusal(h({ "content-type": "application/x-www-form-urlencoded" }))).toBe(415);
    expect(jsonPostRefusal(h({}))).toBe(415);
  });
});

describe("handleJsonPost", () => {
  test("hands the body's fields to the handler and replies 200 with its result, uncached", async () => {
    const { calls, handle } = recorder();
    const title = { mediaType: "movie", tmdbId: 603 };
    const res = await handleJsonPost(post(JSON.stringify({ kind: "pass", title })), REFUSED, handle);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, error: "" });
    expect(calls).toEqual([{ kind: "pass", title }]);
  });

  test("a body that is not a JSON object reaches the handler as no fields", async () => {
    const { calls, handle } = recorder();
    await handleJsonPost(post("[1,2]"), REFUSED, handle);
    await handleJsonPost(post("null"), REFUSED, handle);
    expect(calls).toEqual([{}, {}]);
  });

  test("refuses, without calling the handler: cross-site 403, not sent as JSON 415, not JSON 400", async () => {
    const { calls, handle } = recorder();
    const cross = await handleJsonPost(post("{}", { "Sec-Fetch-Site": "cross-site" }), REFUSED, handle);
    const plain = await handleJsonPost(post("{}", { "Content-Type": "text/plain" }), REFUSED, handle);
    const broken = await handleJsonPost(post("{nope"), REFUSED, handle);
    expect([cross.status, plain.status, broken.status]).toEqual([403, 415, 400]);
    expect(await broken.json()).toEqual(REFUSED);
    expect(calls).toEqual([]);
  });
});

describe("handleJsonPost's byte cap (issue 301)", () => {
  /** A JSON body of exactly `size` bytes: an object whose one string is padded with `fill`. */
  function sized(size: number, fill = "a"): string {
    const frame = JSON.stringify({ pad: "" }).length;
    const unit = new TextEncoder().encode(fill).length;
    const pad = fill.repeat(Math.floor((size - frame) / unit)) + "a".repeat((size - frame) % unit);
    const body = JSON.stringify({ pad });
    expect(new TextEncoder().encode(body).length).toBe(size);
    return body;
  }

  test("a body at the cap is handled, one byte over is refused 413 with the route's reply and a closed connection", async () => {
    const { calls, handle } = recorder();
    const at = await handleJsonPost(post(sized(500)), REFUSED, handle, 500);
    const over = await handleJsonPost(post(sized(501)), REFUSED, handle, 500);
    expect([at.status, over.status]).toEqual([200, 413]);
    expect(await over.json()).toEqual(REFUSED);
    expect(over.headers.get("connection")).toBe("close");
    expect(over.headers.get("cache-control")).toBe("no-store");
    expect(calls.length).toBe(1);
  });

  test("counts bytes, not characters", async () => {
    const { calls, handle } = recorder();
    const body = sized(501, "界"); // three bytes a character: far fewer than 501 characters
    expect(body.length).toBeLessThan(500);
    expect((await handleJsonPost(post(body), REFUSED, handle, 500)).status).toBe(413);
    expect(calls).toEqual([]);
  });

  test("the default cap is JSON_BODY_LIMIT", async () => {
    const { handle } = recorder();
    expect((await handleJsonPost(post(sized(JSON_BODY_LIMIT)), REFUSED, handle)).status).toBe(200);
    expect((await handleJsonPost(post(sized(JSON_BODY_LIMIT + 1)), REFUSED, handle)).status).toBe(413);
  });

  test("a body sent with no Content-Length is still cut off at the cap", async () => {
    const { calls, handle } = recorder();
    const chunk = new TextEncoder().encode(sized(400));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent++ < 1000) controller.enqueue(chunk);
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("http://localhost/api/deck/sort", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body,
      duplex: "half",
    } as RequestInit);
    expect((await handleJsonPost(request, REFUSED, handle, 1000)).status).toBe(413);
    expect(sent).toBeLessThan(10);
    expect(calls).toEqual([]);
  });

  // The regression guard: the largest body a real save can send fits its route's cap, written the worst way
  // JSON.stringify can write it (every unit escaped as \uXXXX: six bytes).
  const worstReview = "\u0001".repeat(REVIEW_MAX_LENGTH);
  const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const title = { mediaType: "movie", tmdbId: 2_000_000_000 };
  const record = {
    ...title,
    status: "seen",
    rating: 9.5,
    review: worstReview,
    reviewVisibility: "friends",
    skipUntil: null,
    updatedAt: "2026-12-11T00:00:00.000Z",
  };

  test("a review save, a rating edit, and an Undo with a longest review in every slot fit REVIEW_BODY_LIMIT", () => {
    const deck = { mode: "for-you", source: "trending" };
    expect(bytesOf({ title, rating: 9.5, review: worstReview, deck })).toBeLessThanOrEqual(REVIEW_BODY_LIMIT);
    const edit = { title, rating: 9.5, review: worstReview, shown: { rating: 9, review: worstReview } };
    expect(bytesOf(edit)).toBeLessThanOrEqual(REVIEW_BODY_LIMIT);
    expect(bytesOf({ title, outcome: { previous: record, current: record } })).toBeLessThanOrEqual(REVIEW_BODY_LIMIT);
  });

  test("a feedback report one character too long fits FEEDBACK_BODY_LIMIT, so core answers it as too long", () => {
    const text = "\u0001".repeat(MAX_FEEDBACK_LENGTH + 1);
    const screen = "/".padEnd(MAX_SCREEN_LENGTH, "x");
    expect(bytesOf({ text, screen, source: "prompt" })).toBeLessThanOrEqual(FEEDBACK_BODY_LIMIT);
  });
});
