// Vercel Blob, the one module that reaches it (CLAUDE.md architecture rule 4).
// Profile photos live here (issue 223). Nothing else in the app imports
// @vercel/blob.
//
// The store is private: no blob has a public URL, and every read goes
// through the app's own route, which asks core who may see it first.
//
// Which store: the one BLOB_READ_WRITE_TOKEN names. Production has the
// production store's token. Local work has the dev store's token in
// .env.development.local. Previews have none on purpose (they share the
// production database and have no sign-in), and neither do CI and the build.
// With no token every call throws BlobUnavailableError, which core answers as
// `photos_unavailable`, so a screen that only shows photos still loads.
//
// Every blob is written once and never overwritten: a new photo gets a new
// pathname. So the CDN cache between Vercel and the store is never stale, and
// reads keep its default.
import { del, get, list, put } from "@vercel/blob";

/** The store can't be used: no token here, or the call failed. */
export class BlobUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BlobUnavailableError";
  }
}

/** A blob's bytes, as read. */
export interface BlobRead {
  stream: ReadableStream<Uint8Array>;
  size: number;
}

/** A blob, as listed. */
export interface BlobListed {
  pathname: string;
  uploadedAt: Date;
}

/** What core needs of a blob store. Tests bind one in memory. */
export interface BlobStore {
  /** Writes a new blob. Throws if the pathname is taken. */
  put(pathname: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** The blob's bytes, or null when there is no blob at the pathname. */
  read(pathname: string): Promise<BlobRead | null>;
  /** Deletes the blobs. A pathname with no blob is fine. */
  delete(pathnames: readonly string[]): Promise<void>;
  /** Every blob whose pathname starts with the prefix. */
  list(prefix: string): Promise<BlobListed[]>;
}

function token(): string {
  const value = process.env.BLOB_READ_WRITE_TOKEN;
  if (!value) throw new BlobUnavailableError("BLOB_READ_WRITE_TOKEN is not set");
  return value;
}

/** Runs a call to the store, and makes any failure a BlobUnavailableError. */
async function call<T>(what: string, run: (token: string) => Promise<T>): Promise<T> {
  const t = token();
  try {
    return await run(t);
  } catch (error) {
    throw new BlobUnavailableError(`blob ${what} failed`, { cause: error });
  }
}

/** A year: a pathname's bytes never change, so the cache between Vercel and the store can keep them. */
const CACHE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export const vercelBlobStore: BlobStore = {
  async put(pathname, bytes, contentType) {
    await call("put", (t) =>
      put(pathname, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
        access: "private",
        token: t,
        contentType,
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: CACHE_MAX_AGE_SECONDS,
      }),
    );
  },

  async read(pathname) {
    const result = await call("get", (t) => get(pathname, { access: "private", token: t }));
    if (result === null || result.statusCode !== 200) return null;
    return { stream: result.stream, size: result.blob.size };
  },

  async delete(pathnames) {
    if (pathnames.length === 0) return;
    await call("delete", (t) => del([...pathnames], { token: t }));
  },

  async list(prefix) {
    const found: BlobListed[] = [];
    let cursor: string | undefined;
    do {
      const page = await call("list", (t) => list({ prefix, cursor, token: t }));
      for (const blob of page.blobs) found.push({ pathname: blob.pathname, uploadedAt: blob.uploadedAt });
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return found;
  },
};
