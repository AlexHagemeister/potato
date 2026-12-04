// The pure rules of profile photos (issue 223, part of Friends): what an
// upload may be, how many a day, and the default picture for someone with no
// photo. No database, no framework, and no image library, so a screen can
// import it: the Profile row checks the size before it sends, and every
// avatar draws its default from defaultAvatar.

/** Why an upload was refused. */
export type PhotoProblem =
  /** Not bytes at all (a caller's bug, or a body that never arrived). */
  | "not_bytes"
  /** Zero bytes. */
  | "empty"
  /** More than MAX_PHOTO_UPLOAD_BYTES, or more pixels than MAX_PHOTO_INPUT_PIXELS. */
  | "too_big"
  /** The bytes are not a JPEG, PNG, or WebP image that decodes. An SVG, a renamed file, a broken image. */
  | "not_an_image";

/**
 * The most bytes one upload may carry. Vercel refuses a Function request
 * body over 4.5 MB before our code runs (Vercel's Functions limits, read
 * 2026-12-03), so this stays under it. The Profile row shrinks a photo in the
 * browser before it sends it, so a phone's photo is far smaller than this.
 */
export const MAX_PHOTO_UPLOAD_BYTES = 4_000_000;

/**
 * The most pixels an upload may have, checked from the image's header before
 * it is decoded, so a small file that would decode to a huge image (a
 * decompression bomb) is refused without the memory. 48 megapixels is the
 * largest iPhone camera's photo.
 */
export const MAX_PHOTO_INPUT_PIXELS = 48_000_000;

/** The side of the square every stored photo is, in pixels: sharp at 88 points on a 3x screen. */
export const PHOTO_SIZE = 256;

/**
 * The most photos one account may upload in a day (counted from the first of
 * them). The Hobby plan includes 2,000 Blob uploads a month for the whole
 * account, and past that Blob stops for 30 days, so one account must not be
 * able to spend them.
 */
export const PHOTO_UPLOADS_PER_DAY = 10;

/** The content type every stored photo has: image.ts writes WebP. */
export const PHOTO_CONTENT_TYPE = "image/webp";

/** The form of a photo id: 32 lowercase hex digits, new on every upload. */
export const PHOTO_ID = /^[0-9a-f]{32}$/;

const COLORS = ["#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];

function colorOf(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length];
}

/** The first character of the text that is a letter or a digit (a whole emoji or accented letter counts), or null. */
function firstMark(text: string): string | null {
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    // A username may start with underscores, and a name with spaces or quotes: skip to the first real mark.
    if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(segment)) return segment;
  }
  return null;
}

/** The picture of someone without a photo: a letter on a colored circle. */
export interface DefaultAvatar {
  letter: string;
  /** A CSS color. */
  color: string;
}

/**
 * The default picture: the first letter of the username on a circle whose
 * color the username sets, so a person has the same picture on every screen
 * and device, and keeps it when they change their display name. With no
 * username yet (only its owner sees them then), the name's first letter and a
 * color from the name, and "?" when neither has a letter.
 */
export function defaultAvatar(username: string | null, name: string): DefaultAvatar {
  if (username) {
    return { letter: firstMark(username) ?? firstMark(name) ?? "?", color: colorOf(username) };
  }
  return { letter: firstMark(name) ?? "?", color: colorOf(name.trim()) };
}
