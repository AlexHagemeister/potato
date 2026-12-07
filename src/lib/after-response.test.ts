import { expect, test } from "bun:test";
import { deferAfterResponse } from "./after-response";

test("outside a request scope, where after() throws, the write runs here and is awaited (issue 291)", async () => {
  let landed = false;
  await deferAfterResponse(async () => {
    await Bun.sleep(5);
    landed = true;
  });
  expect(landed).toBe(true);
});
