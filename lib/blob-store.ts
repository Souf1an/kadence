// The four Blob operations the dish photos use, behind one small interface so tests inject an
// in-memory store (scripts/blob-mock.ts) and spend no monthly Blob operations (owner, Dec 7).
//
// Credentials (@vercel/blob reads them itself; nothing here reads or logs them):
//   - on Vercel, a store connected to the project authenticates with Vercel OIDC (VERCEL_OIDC_TOKEN
//     plus BLOB_STORE_ID, per the package's own docs). Production's store is connected to Production
//     only, so its credential never reaches a local machine;
//   - locally, BLOB_READ_WRITE_TOKEN of the dev store kadence-dev, in .env only.
// Without either, every call throws; the photo core turns that into PHOTO_STORE_UNAVAILABLE.
//
// Tests never reach the real store unless BLOB_LIVE=1 (owner, Dec 8): see assertBlobAllowed below.
import { del, list, put } from "@vercel/blob";

export type StoredBlob = { url: string; pathname: string; uploadedAt: Date };

export interface BlobStore {
  /** Uploads a public file; the store adds a random suffix to the pathname. */
  put(pathname: string, body: Uint8Array, contentType: string): Promise<{ url: string; pathname: string }>;
  /** Deletes files by URL (free of charge on Vercel Blob). No error for a file that is already gone. */
  del(urls: string[]): Promise<void>;
  /** Every file under a prefix (all pages). */
  list(prefix: string): Promise<StoredBlob[]>;
}

const YEAR = 365 * 24 * 3600;

// A test run is a scripts/test-* process, or a server started by scripts/with-server.ts (KADENCE_TEST=1).
function assertBlobAllowed() {
  const testRun = process.env.KADENCE_TEST === "1" || /[\/]scripts[\/]test-[^\/]*$/.test(process.argv[1] ?? "");
  if (testRun && process.env.BLOB_LIVE !== "1") {
    throw Object.assign(new Error("real Blob operations in a test need BLOB_LIVE=1"), { name: "BlobLiveNotAllowed" });
  }
}

export const vercelBlobStore: BlobStore = {
  async put(pathname, body, contentType) {
    assertBlobAllowed();
    const r = await put(pathname, Buffer.from(body), {
      access: "public",
      addRandomSuffix: true, // a replaced photo gets a new URL; the CDN caches a URL for up to a month
      contentType,
      cacheControlMaxAge: YEAR,
    });
    return { url: r.url, pathname: r.pathname };
  },
  async del(urls) {
    assertBlobAllowed();
    if (urls.length > 0) await del(urls);
  },
  async list(prefix) {
    assertBlobAllowed();
    const out: StoredBlob[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      for (const b of page.blobs) out.push({ url: b.url, pathname: b.pathname, uploadedAt: new Date(b.uploadedAt) });
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  },
};
