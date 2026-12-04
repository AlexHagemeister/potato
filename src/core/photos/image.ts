// Turns an upload into the photo the app stores (issue 223): a PHOTO_SIZE
// square WebP with nothing of the original but its pixels. Server only (sharp
// is a native module; lint keeps it out of browser code).
//
// What it guards against, in order:
//   - Size: zero bytes, or more than MAX_PHOTO_UPLOAD_BYTES, refused before
//     anything reads them.
//   - Type: the first bytes must be a JPEG, PNG, or WebP signature, whatever
//     the file's name or the request's content type say. An SVG (which sharp
//     would otherwise render, scripts and outside links included), HTML
//     renamed .jpg, and everything else stop here, before the decoder sees them.
//   - Decompression bombs: sharp reads the size from the header and refuses
//     more than MAX_PHOTO_INPUT_PIXELS before it decodes.
//   - Privacy: the output is a new image written from the pixels alone. sharp
//     keeps no EXIF, GPS, ICC, or XMP data unless asked to, and this never
//     asks. The orientation EXIF carries is applied to the pixels first, so a
//     phone photo is not stored sideways. image.test.ts feeds a JPEG with GPS
//     in it and checks none comes out.
//   - Animation: only the first frame is read.
import sharp from "sharp";
import { fail, ok, type Result } from "../result";
import { MAX_PHOTO_INPUT_PIXELS, MAX_PHOTO_UPLOAD_BYTES, PHOTO_SIZE, type PhotoProblem } from "./rule";

type Format = "jpeg" | "png" | "webp";

/** The format the first bytes say, or null for anything else. */
export function sniffFormat(bytes: Uint8Array): Format | null {
  const at = (offset: number, ...values: number[]) => values.every((v, i) => bytes[offset + i] === v);
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  // "RIFF", four bytes of length, "WEBP".
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}

const refuse = (reason: PhotoProblem) => fail<Uint8Array>({ code: "invalid_photo", reason });

/**
 * The stored photo made from an upload: PHOTO_SIZE pixels square, cropped
 * from the middle, WebP, no metadata. Errors: `invalid_photo`.
 */
export async function toStoredPhoto(bytes: unknown): Promise<Result<Uint8Array>> {
  if (!(bytes instanceof Uint8Array)) return refuse("not_bytes");
  if (bytes.byteLength === 0) return refuse("empty");
  if (bytes.byteLength > MAX_PHOTO_UPLOAD_BYTES) return refuse("too_big");
  const format = sniffFormat(bytes);
  if (format === null) return refuse("not_an_image");

  const options = { limitInputPixels: MAX_PHOTO_INPUT_PIXELS, failOn: "error", pages: 1 } as const;
  try {
    const meta = await sharp(bytes, options).metadata();
    // The decoder must agree with the signature: a file that starts like a JPEG and is something else is refused.
    if (meta.format !== format || !meta.width || !meta.height) return refuse("not_an_image");
    if (meta.width * meta.height > MAX_PHOTO_INPUT_PIXELS) return refuse("too_big");
    const out = await sharp(bytes, options)
      .rotate()
      .resize(PHOTO_SIZE, PHOTO_SIZE, { fit: "cover", position: "centre" })
      .webp({ quality: 80 })
      .toBuffer();
    // A copy, not a view: under Bun a view of the native buffer sharp returns can outlive its memory.
    return ok(new Uint8Array(out));
  } catch (error) {
    // sharp's own words for a header over the pixel limit.
    if (error instanceof Error && /pixel limit/i.test(error.message)) return refuse("too_big");
    return refuse("not_an_image");
  }
}
