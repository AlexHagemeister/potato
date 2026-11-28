import { describe, expect, test } from "bun:test";
import { afterFailedStatusRead } from "./failed-status-read";

describe("afterFailedStatusRead", () => {
  test("a failed re-read of titles changed since (a card write that failed offline): keep the rows and scroll", () => {
    expect(afterFailedStatusRead({ lost: false, recheck: false })).toBe("keep");
  });

  test("rows kept for Back whose full read failed: search again from the first page (PR 183)", () => {
    expect(afterFailedStatusRead({ lost: false, recheck: true })).toBe("start_over");
  });

  test("the change log no longer reaches back to the rows: search again", () => {
    expect(afterFailedStatusRead({ lost: true, recheck: false })).toBe("start_over");
    expect(afterFailedStatusRead({ lost: true, recheck: true })).toBe("start_over");
  });
});
