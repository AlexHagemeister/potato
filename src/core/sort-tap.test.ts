import { describe, expect, test } from "bun:test";
import { mayHaveLanded, sendSortTap, sortTap } from "./sort-tap";

type Answer = { ok: boolean; retry?: boolean } | null;
const OK = { ok: true };
const REFUSED = { ok: false };
const FAULT = { ok: false, retry: true };

/** Sends `tap`, answering each request in turn, and returns the ids sent. */
async function send(tap: ReturnType<typeof sortTap>, answers: Answer[], stop?: () => boolean) {
  const ids: string[] = [];
  const answer = await sendSortTap(tap, async (id) => {
    ids.push(id);
    return answers.shift()!;
  }, stop);
  return { ids, answer };
}

test("mayHaveLanded: no answer and the server's fault, never a save or a refusal", () => {
  expect([null, FAULT, OK, REFUSED].map(mayHaveLanded)).toEqual([true, true, false, false]);
});

describe("sortTap", () => {
  test("the same button keeps the tap, another button or nothing kept is a new one", () => {
    const skip = sortTap(null, "skip");
    expect(sortTap(skip, "skip")).toBe(skip);
    expect(sortTap(skip, "pass").writeId).not.toBe(skip.writeId);
    expect(sortTap(null, "skip").writeId).not.toBe(skip.writeId);
  });
});

describe("sendSortTap", () => {
  test("a first send goes once, whatever its answer", async () => {
    for (const answer of [null, FAULT, OK, REFUSED]) {
      expect(await send(sortTap(null, "skip"), [answer])).toEqual({ ids: [expect.any(String)], answer });
    }
  });

  test("sent again, it uses the same id, and only a refusal sends it once more, with a new one", async () => {
    for (const answer of [null, FAULT, OK]) {
      const tap = sortTap(null, "skip");
      const id = tap.writeId;
      await send(tap, [null]);
      expect(await send(tap, [answer])).toEqual({ ids: [id], answer });
    }
    const tap = sortTap(null, "skip");
    const id = tap.writeId;
    await send(tap, [null]);
    const { ids, answer } = await send(tap, [REFUSED, OK]);
    expect(answer).toEqual(OK);
    expect(ids).toEqual([id, tap.writeId]);
    expect(tap.writeId).not.toBe(id);
  });

  test("a refusal stands when told to stop", async () => {
    const tap = sortTap(null, "skip");
    await send(tap, [null]);
    expect((await send(tap, [REFUSED], () => true)).ids).toHaveLength(1);
  });
});
