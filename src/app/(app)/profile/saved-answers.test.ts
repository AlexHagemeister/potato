import { describe, expect, test } from "bun:test";
import { newest, type Answer } from "./saved-answers";

const answer = (userId: string, at: number, value: string): Answer<string> => ({ userId, at, value });

describe("newest: a render against the last saved answer (issue 358)", () => {
  const saved = answer("a", 200, "saved");

  test("with nothing saved, the render shows", () => {
    expect(newest(answer("a", 100, "render"), undefined).value).toBe("render");
  });

  test("a render read before the save shows the saved answer, whichever arrived first", () => {
    expect(newest(answer("a", 199, "render"), saved).value).toBe("saved");
    expect(newest(answer("a", 200, "render"), saved).value).toBe("saved");
  });

  test("a render read after the save replaces it, so a change from another device shows", () => {
    expect(newest(answer("a", 201, "render"), saved).value).toBe("render");
  });

  test("another user's saved answer never shows", () => {
    expect(newest(answer("b", 100, "render"), saved).value).toBe("render");
  });
});
