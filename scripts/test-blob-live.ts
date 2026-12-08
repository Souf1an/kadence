// npm run test:blob-live: ONE short smoke test against the real DEV Blob store (kadence-dev), by hand,
// outside verify (owner, Dec 7: most tests use the in-memory mock to spare monthly operations).
// About 4 operations: one put, two listings, one delete (deletes are free).
//
//   $env:BLOB_LIVE="1"; npm run test:blob-live
//
// Checks: put() through lib/blob-store.ts returns an https URL that passes the action's URL rule
// (validStoredPhotoUrl), with the random suffix; the file is served publicly with the right type and
// bytes; list() finds it; del() removes it from the listing. Cleanup in `finally`, with a final listing
// of the test prefix as proof of zero leftovers. Never prints the store host or a token.
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { vercelBlobStore } from "../lib/blob-store";
import { PHOTO_PREFIX, photoPathname, validStoredPhotoUrl } from "../lib/dish-photo-rules";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean) {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
}

async function main() {
  if (process.env.VERCEL) {
    console.error("STOP  test:blob-live runs locally against the dev store only");
    process.exit(2);
  }
  if (process.env.BLOB_LIVE !== "1") {
    console.error("STOP  test:blob-live makes real Blob operations: set BLOB_LIVE=1");
    process.exit(2);
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error("STOP  BLOB_READ_WRITE_TOKEN (the dev store kadence-dev) is not set in .env");
    process.exit(2);
  }
  const rid = `livetest-${randomBytes(6).toString("hex")}`;
  const iid = `item-${randomBytes(6).toString("hex")}`;
  const prefix = `${PHOTO_PREFIX}${rid}/`;
  const body = new Uint8Array(readFileSync("scripts/fixtures/photos/thumb.webp"));
  const started = Date.now();
  let url: string | null = null;
  try {
    const r = await vercelBlobStore.put(photoPathname(rid, iid, "thumb", "webp"), body, "image/webp");
    url = r.url;
    check("put returns an https URL that passes validStoredPhotoUrl", validStoredPhotoUrl(r.url, rid, iid));
    check("the store added a random suffix", r.pathname !== photoPathname(rid, iid, "thumb", "webp") && r.pathname.startsWith(`${prefix}${iid}/thumb-`));
    const res = await fetch(r.url);
    const got = new Uint8Array(await res.arrayBuffer());
    check("the file is public (200)", res.status === 200);
    check("served as image/webp", res.headers.get("content-type") === "image/webp");
    check("served bytes are the uploaded bytes", got.length === body.length && got.every((v, i) => v === body[i]));
    check("cache-control carries a long max-age", /max-age=(\d+)/.test(res.headers.get("cache-control") ?? "") && Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1]) >= 2_592_000);
    const listed = await vercelBlobStore.list(prefix);
    check("list finds exactly the one file", listed.length === 1 && listed[0].url === r.url);
    await vercelBlobStore.del([r.url]);
    url = null;
  } finally {
    if (url) await vercelBlobStore.del([url]).catch(() => undefined);
    const left = await vercelBlobStore.list(prefix);
    check("zero leftovers under the test prefix after delete", left.length === 0);
  }
  console.log(`test-blob-live: ${failures === 0 ? "PASS" : "FAIL"} ${checks - failures}/${checks} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error: { name?: string; code?: string }) => {
  console.error("test-blob-live could not run", { name: error?.name, code: error?.code });
  process.exitCode = 2;
});
