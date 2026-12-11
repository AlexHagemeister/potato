// Reads a request's body with a byte cap (issue 301). HTTP glue, no app logic.
//
// The cap holds whatever the request says about itself: a declared
// Content-Length over the cap is refused before anything is read, and the
// bytes are counted as they arrive, so a body sent without a Content-Length
// (chunked) or with one that understates it is still cut off one chunk past
// the cap, never read whole.

/** The body, read no further than one chunk past `maxBytes`, or "too_big". */
export async function readCappedBody(request: Request, maxBytes: number): Promise<Uint8Array | "too_big"> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return "too_big";
  if (!request.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return "too_big";
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

/**
 * The headers of a 413 answer. The rest of the body was never read, and on a
 * kept-alive connection its bytes would be read as the next request, so the
 * answer closes the connection.
 */
export const TOO_BIG_HEADERS = { "Cache-Control": "no-store", Connection: "close" } as const;
