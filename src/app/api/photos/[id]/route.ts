import { readPhoto } from "@/core/photos";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { requestFlags } from "@/lib/request-flags";

// One profile photo's bytes (issue 223), behind the `friends` flag. The photo
// store is private, so this route is the only way a photo reaches a screen.
// Thin glue (CLAUDE.md rule 3): it resolves the reader from the session
// cookie, never from client input, and asks core, which decides whether this
// reader may see this photo (core/photos/photos.ts) on every request.
//
//   GET /api/photos/<photo id>
//
// 200 image/webp     the photo. A photo id names one upload and its bytes never change, so the browser may keep it.
// 404 (empty)        everything else alike: the flag off for the reader, signed out, an id that is malformed,
//                    never existed, was replaced or removed, or is not this reader's to see. Every method but
//                    GET answers the same, so nothing here says the route exists (issue 262).
// 503 (empty)        the photo store failed. The screen shows the default picture instead.
export const dynamic = "force-dynamic";

const NOTHING = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** A week. The id in the URL changes with every new photo, so a kept copy is never the wrong picture. */
const KEEP_SECONDS = 7 * 24 * 60 * 60;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (await requestFlags.offResponse("friends")) return NOTHING();
  // After the release the flag is on for a signed-out caller too. A photo never is.
  const user = await getCurrentUserForRequest();
  if (!user) return NOTHING();
  const { id } = await params;
  try {
    const read = await readPhoto(user.id, id);
    if (!read.ok) {
      if (read.error.code === "photos_unavailable") return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
      return NOTHING();
    }
    return new Response(read.value.stream, {
      headers: {
        // Always the type core stored, never one a blob claims, and never sniffed by the browser.
        "Content-Type": read.value.contentType,
        // No Content-Length: the store's reported size can be 0 (a chunked answer) or the compressed length, and a
        // length that doesn't match the stream breaks the image. The runtime frames the stream itself.
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        // The reader's own browser only: never a shared cache, which would not ask core who is reading.
        "Cache-Control": `private, max-age=${KEEP_SECONDS}, immutable`,
      },
    });
  } catch (error) {
    console.error("photos: the read failed:", error);
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export const POST = NOTHING;
export const PUT = NOTHING;
export const PATCH = NOTHING;
export const DELETE = NOTHING;
export const OPTIONS = NOTHING;
