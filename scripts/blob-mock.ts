// In-memory BlobStore for tests (lib/blob-store.ts): zero Vercel Blob operations (owner, Dec 7).
// URLs look like the real public store's (https://<store>.public.blob.vercel-storage.com/<pathname>
// with a random suffix before the extension), so URL validation runs on realistic input.
// Hooks let a test break one call, rewrite the returned URL or backdate a file.
import { randomBytes } from "node:crypto";
import type { BlobStore, StoredBlob } from "../lib/blob-store";

export type MockBlobStore = BlobStore & {
  files: Map<string, StoredBlob & { bytes: Uint8Array; contentType: string }>;
  ops: { put: number; del: number; list: number };
  /** Throw on the next put / del when set (cleared after it fires). */
  failNextPut: boolean;
  failNextDel: boolean;
  /** Rewrites the URL put() returns (to test URL validation). */
  rewriteUrl: ((url: string) => string) | null;
  /** Runs after each successful put (to change the database between the upload and the commit). */
  afterPut: (() => Promise<void>) | null;
  has(url: string): boolean;
  /** Adds a file directly (an orphan), optionally backdated. */
  plant(pathname: string, ageMs?: number): string;
};

export function mockBlobStore(host = "mockstore.public.blob.vercel-storage.com"): MockBlobStore {
  const files: MockBlobStore["files"] = new Map();
  const urlOf = (pathname: string) => `https://${host}/${pathname}`;
  const suffixed = (pathname: string) => {
    const dot = pathname.lastIndexOf(".");
    return `${pathname.slice(0, dot)}-${randomBytes(15).toString("base64url").replace(/[-_]/g, "x")}${pathname.slice(dot)}`;
  };
  const store: MockBlobStore = {
    files,
    ops: { put: 0, del: 0, list: 0 },
    failNextPut: false,
    failNextDel: false,
    rewriteUrl: null,
    afterPut: null,
    async put(pathname, body, contentType) {
      store.ops.put++;
      if (store.failNextPut) {
        store.failNextPut = false;
        throw Object.assign(new Error("mock put failure"), { name: "BlobServiceNotAvailable" });
      }
      const p = suffixed(pathname);
      const url = urlOf(p);
      files.set(url, { url, pathname: p, uploadedAt: new Date(), bytes: body, contentType });
      if (store.afterPut) await store.afterPut();
      return { url: store.rewriteUrl ? store.rewriteUrl(url) : url, pathname: p };
    },
    async del(urls) {
      store.ops.del++;
      if (store.failNextDel) {
        store.failNextDel = false;
        throw Object.assign(new Error("mock del failure"), { name: "BlobServiceNotAvailable" });
      }
      for (const u of urls) files.delete(u);
    },
    async list(prefix) {
      store.ops.list++;
      return [...files.values()].filter((f) => f.pathname.startsWith(prefix)).map(({ url, pathname, uploadedAt }) => ({ url, pathname, uploadedAt }));
    },
    has: (url) => files.has(url),
    plant(pathname, ageMs = 0) {
      const url = urlOf(pathname);
      files.set(url, { url, pathname, uploadedAt: new Date(Date.now() - ageMs), bytes: new Uint8Array([1]), contentType: "image/webp" });
      return url;
    },
  };
  return store;
}
