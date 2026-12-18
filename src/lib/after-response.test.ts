import { expect, test } from "bun:test";
// A query string loads a fresh copy, so another test file's mock of this module (friends/expired-details.test.ts) never
// stands in for the real one.
const fresh = "./after-response?real";
const { deferAfterResponse } = (await import(fresh)) as typeof import("./after-response");

test("outside a request scope, where after() throws, the write runs here and is awaited (issue 291)", async () => {
  let landed = false;
  await deferAfterResponse(async () => {
    await Bun.sleep(5);
    landed = true;
  });
  expect(landed).toBe(true);
});
