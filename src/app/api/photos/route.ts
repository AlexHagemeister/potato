import { removePhoto, setPhoto } from "@/core/photos";
import { MAX_PHOTO_UPLOAD_BYTES } from "@/core/photos/rule";
import { readCappedBody, TOO_BIG_HEADERS } from "@/lib/capped-body";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { notFoundResponse, requestFlags } from "@/lib/request-flags";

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
// 404 (empty)         the flag is off for this account, and every other method (requestFlags.route, issue 262).
//                     OPTIONS on Vercel answers 204 (empty) instead, as an unknown path does there (issue 344).
export const dynamic = "force-dynamic";

export type PhotoError = "cross_site" | "not_bytes" | "too_big" | "empty" | "not_an_image" | "too_many" | "signed_out" | "unavailable";
export type PhotoResponse = { ok: true; photo: string | null } | { ok: false; error: PhotoError };

function reply(body: PhotoResponse, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** The checks every call passes after the flag (read first by requestFlags.route). A Response to return, or the signed-in user's id. */
async function admit(request: Request): Promise<Response | string> {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return reply({ ok: false, error: "cross_site" }, 403);
  const user = await getCurrentUserForRequest();
  if (!user) return reply({ ok: false, error: "signed_out" }, 401);
  return user.id;
}

async function upload(request: Request): Promise<Response> {
  const admitted = await admit(request);
  if (typeof admitted !== "string") return admitted;
  if (request.headers.get("content-type") !== "application/octet-stream") return reply({ ok: false, error: "not_bytes" }, 415);
  try {
    const bytes = await readCappedBody(request, MAX_PHOTO_UPLOAD_BYTES);
    if (bytes === "too_big") {
      // The rest of the body was never read, so this answer closes the connection (TOO_BIG_HEADERS says why).
      return Response.json({ ok: false, error: "too_big" } satisfies PhotoResponse, { status: 413, headers: TOO_BIG_HEADERS });
    }
    const result = await setPhoto(admitted, bytes);
    if (result.ok) return reply({ ok: true, photo: result.value.photo }, 200);
    switch (result.error.code) {
      case "feature_off":
        return notFoundResponse();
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

async function remove(request: Request): Promise<Response> {
  const admitted = await admit(request);
  if (typeof admitted !== "string") return admitted;
  try {
    const result = await removePhoto(admitted);
    if (result.ok) return reply({ ok: true, photo: null }, 200);
    if (result.error.code === "feature_off") return notFoundResponse();
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") return reply({ ok: false, error: "signed_out" }, 401);
    console.error("photos: the removal was refused:", result.error);
    return reply({ ok: false, error: "unavailable" }, 503);
  } catch (error) {
    console.error("photos: the removal failed:", error);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("friends", { POST: upload, DELETE: remove });
