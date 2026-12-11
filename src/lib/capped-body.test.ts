import { describe, expect, test } from "bun:test";
import { readCappedBody } from "./capped-body";

/** A request whose body arrives in the given chunks, with no Content-Length unless one is given. */
function streamed(chunks: Uint8Array[], contentLength?: number): { request: Request; pulled: () => number } {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled === chunks.length) return controller.close();
      controller.enqueue(chunks[pulled++]);
    },
  }, { highWaterMark: 0 });
  const headers: Record<string, string> = {};
  if (contentLength !== undefined) headers["content-length"] = String(contentLength);
  const request = new Request("http://localhost/x", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  return { request, pulled: () => pulled };
}

const bytes = (n: number) => new Uint8Array(n).fill(97);

describe("readCappedBody", () => {
  test("reads a body at the cap whole", async () => {
    const out = await readCappedBody(new Request("http://localhost/x", { method: "POST", body: bytes(100) }), 100);
    expect(out).toBeInstanceOf(Uint8Array);
    expect((out as Uint8Array).byteLength).toBe(100);
  });

  test("refuses a declared Content-Length over the cap without reading", async () => {
    const { request, pulled } = streamed([bytes(10)], 101);
    expect(await readCappedBody(request, 100)).toBe("too_big");
    expect(pulled()).toBe(0);
  });

  test("counts the bytes of a body sent with no Content-Length, and stops one chunk past the cap", async () => {
    const { request, pulled } = streamed([bytes(60), bytes(60), bytes(60), bytes(60)]);
    expect(await readCappedBody(request, 100)).toBe("too_big");
    expect(pulled()).toBeLessThan(4);
  });

  test("counts the bytes when Content-Length understates them", async () => {
    const { request } = streamed([bytes(60), bytes(60)], 10);
    expect(await readCappedBody(request, 100)).toBe("too_big");
  });

  test("joins a streamed body under the cap in order", async () => {
    const { request } = streamed([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect(Array.from((await readCappedBody(request, 100)) as Uint8Array)).toEqual([1, 2, 3]);
  });

  test("an empty body is empty", async () => {
    const out = await readCappedBody(new Request("http://localhost/x", { method: "POST" }), 100);
    expect((out as Uint8Array).byteLength).toBe(0);
  });
});
