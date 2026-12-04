import { removePhoto, setPhoto } from "@/core/photos";
import { MAX_PHOTO_UPLOAD_BYTES } from "@/core/photos/rule";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { requestFlags } from "@/lib/request-flags";

// Your profile photo (issue 223), behind the `friends` flag: upload a new one
// (which replaces any you had), or remove it. Thin glue (CLAUDE.md rule 3): it
// resolves the user from the session cookie, never from client input, and
// calls core, which checks the bytes and makes the stored photo.
//
// A route rather than a server action because of the body: a server action
// takes 1 MB by default, and the request is the photo itself.
//
//   POST   /api/photos   body: the image's bytes, Content-Type application/octet-stream
//   DELETE /api/photos
//
// 200 { ok: true, photo }       POST: the new photo's id. DELETE: photo is null.
// 4xx/503 { ok: false, error }  why, as a code the Profile row words:
//   403 cross_site    the request came from another site (Sec-Fetch-Site)
//   415 not_bytes     the body was not sent as bytes. A page on another site can't send that without a CORS
//                     preflight, which this route never answers.
//   413 too_big       over MAX_PHOTO_UPLOAD_BYTES, or more pixels than core takes
//   400 empty | not_an_image
//   429 too_many      the account's uploads for the day are used up
//   401 signed_out
//   503 unavailable   the photo store or the database failed
// 404 (empty)         the flag is off for this account, and every other method.
export const dynamic = "force-dynamic";

export type PhotoError = "cross_site" | "not_bytes" | "too_big" | "empty" | "not_an_image" | "too_many" | "signed_out" | "unavailable";
export type PhotoResponse = { ok: true; photo: string | null } | { ok: false; error: PhotoError };

function reply(body: PhotoResponse, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

const NOTHING = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** The checks every call passes first. A Response to return, or the signed-in user's id. */
async function admit(request: Request): Promise<Response | string> {
  if (await requestFlags.offResponse("friends")) return NOTHING();
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return reply({ ok: false, error: "cross_site" }, 403);
  const user = await getCurrentUserForRequest();
  if (!user) return reply({ ok: false, error: "signed_out" }, 401);
  return user.id;
}

/** The body, read no further than one byte past the limit, or "too_big". */
async function readCapped(request: Request): Promise<Uint8Array | "too_big"> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PHOTO_UPLOAD_BYTES) return "too_big";
  if (!request.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PHOTO_UPLOAD_BYTES) {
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

export async function POST(request: Request): Promise<Response> {
  const admitted = await admit(request);
  if (typeof admitted !== "string") return admitted;
  if (request.headers.get("content-type") !== "application/octet-stream") return reply({ ok: false, error: "not_bytes" }, 415);
  try {
    const bytes = await readCapped(request);
    if (bytes === "too_big") {
      // The rest of the body was never read. On a kept-alive connection its bytes would be read as the next
      // request, so this answer closes the connection.
      return Response.json({ ok: false, error: "too_big" } satisfies PhotoResponse, {
        status: 413,
        headers: { "Cache-Control": "no-store", Connection: "close" },
      });
    }
    const result = await setPhoto(admitted, bytes);
    if (result.ok) return reply({ ok: true, photo: result.value.photo }, 200);
    switch (result.error.code) {
      case "feature_off":
        return NOTHING();
      case "invalid_photo": {
        const reason = result.error.reason;
        if (reason === "too_big") return reply({ ok: false, error: "too_big" }, 413);
        return reply({ ok: false, error: reason === "empty" ? "empty" : "not_an_image" }, 400);
      }
      case "too_many_photos":
        return reply({ ok: false, error: "too_many" }, 429);
      case "unknown_user":
      case "invalid_user":
        return reply({ ok: false, error: "signed_out" }, 401);
      default:
        console.error("photos: the upload was refused:", result.error);
        return reply({ ok: false, error: "unavailable" }, 503);
    }
  } catch (error) {
    console.error("photos: the upload failed:", error);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const admitted = await admit(request);
  if (typeof admitted !== "string") return admitted;
  try {
    const result = await removePhoto(admitted);
    if (result.ok) return reply({ ok: true, photo: null }, 200);
    if (result.error.code === "feature_off") return NOTHING();
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") return reply({ ok: false, error: "signed_out" }, 401);
    console.error("photos: the removal was refused:", result.error);
    return reply({ ok: false, error: "unavailable" }, 503);
  } catch (error) {
    console.error("photos: the removal failed:", error);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}

export const GET = NOTHING;
export const PUT = NOTHING;
export const PATCH = NOTHING;
export const OPTIONS = NOTHING;
