import { describe, expect, test } from "bun:test";
import { validateWriteId } from "./library/validate";
import { newWriteId } from "./write-id";

describe("newWriteId (issue 338)", () => {
  test("is a write id core accepts", () => {
    for (let i = 0; i < 50; i++) expect(validateWriteId(newWriteId()).ok).toBe(true);
  });

  test("each call is a new id", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newWriteId()));
    expect(ids.size).toBe(200);
  });

  test("reads every random byte, in a UUID's shape", () => {
    const id = newWriteId((b) => b.map((_, i) => i * 17));
    expect(id).toBe("00112233-4455-6677-8899-aabbccddeeff");
  });
});
