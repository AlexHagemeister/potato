import { describe, expect, test } from "bun:test";
import { afterFailedStatusRead } from "./failed-status-read";

describe("afterFailedStatusRead", () => {
  test("a failed read of rows kept for Back, or of titles changed since (a card write that failed offline): keep the rows and scroll", () => {
    expect(afterFailedStatusRead({ lost: false })).toBe("keep");
  });

  test("the change log no longer reaches back to the rows: search again", () => {
    expect(afterFailedStatusRead({ lost: true })).toBe("start_over");
  });
});
