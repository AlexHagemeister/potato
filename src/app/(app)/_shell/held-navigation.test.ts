import { describe, expect, test } from "bun:test";
import { holdNavigations } from "./held-navigation";

/** A fetch that fails `failures` times, then answers. */
function flaky(failures: number) {
  let sent = 0;
  const send = (async () => {
    if (++sent <= failures) throw new TypeError("Load failed");
    return new Response("ok");
  }) as unknown as typeof fetch;
  return { send, sent: () => sent };
}

const now = async () => {};

describe("holdNavigations", () => {
  test("a request for a screen is sent again until it gets through", async () => {
    const { send, sent } = flaky(3);
    const answer = await holdNavigations(send, now)("/lists", { headers: { rsc: "1" } });
    expect(await answer.text()).toBe("ok");
    expect(sent()).toBe(4);
  });

  test("a prefetch, a server action, and the app's own requests fail at once, as they always have", async () => {
    const others: RequestInit[] = [
      { headers: { rsc: "1", "next-router-prefetch": "1" } },
      { headers: { rsc: "1", "next-router-segment-prefetch": "/_tree" } },
      { method: "POST", headers: { "next-action": "id" } },
      {},
    ];
    for (const init of others) {
      const { send, sent } = flaky(1);
      await expect(holdNavigations(send, now)("/lists", init)).rejects.toThrow("Load failed");
      expect(sent()).toBe(1);
    }
  });

  test("a request the router gave up on is not sent again", async () => {
    const { send, sent } = flaky(1);
    await expect(holdNavigations(send, now)("/lists", { headers: { rsc: "1" }, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(sent()).toBe(1);
  });
});
