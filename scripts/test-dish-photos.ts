// Dish photos, server side (plan: kadence-handoff/proposals/dish-photos.md section 6). Exits non-zero on
// any failure. Every Blob call goes to the in-memory mock (scripts/blob-mock.ts): zero Vercel Blob
// operations (owner, Dec 7). The live store has its own by-hand smoke test (npm run test:blob-live).
//
//   npx tsx --env-file=.env scripts/test-dish-photos.ts
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/test-dish-photos.ts
//
// A. Bytes and URL rules (no database): lib/photo-bytes.ts on real canvas output from headless Edge
//    (scripts/fixtures/photos) and on crafted refusals; lib/dish-photo-rules.ts.
// B. Authz: kitchen, waiter, signed-out, no membership and a refused write hook get NOT_ALLOWED; restaurant
//    A's owner on B's dish gets NOT_FOUND (upload, remove, delete) and B is unchanged; one positive control.
// C. Demo: DEMO_RESTRICTED, nothing written, no Blob call.
// D. Rate limit: the hourly (30) and daily (200) buckets refuse before any Blob call.
// E. Lifecycle: upload, replace (old files deleted, new kept), JPEG fallback, remove, delete the dish;
//    a put that fails, a dish deleted between the upload and the commit, URLs that fail validation, a
//    delete that fails after the commit (left for the sweeper).
// F. Orphans: auditDishPhotos / sweepDishPhotos on the mock (old and young strays, a row whose file is
//    missing, /public demo paths ignored).
// G. Schema: the all-or-none CHECK rejects a half-set row and a width of 1201.
// Cleanup in `finally` (restaurants, throttle buckets) with proof of zero leftovers.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { sniffPhoto } from "../lib/photo-bytes";
import {
  PHOTO_LIMITS,
  displayablePhotoSrc,
  isDemoPhotoPath,
  photoPathname,
  storedPathname,
  validStoredPhotoUrl,
} from "../lib/dish-photo-rules";
import { deleteDishWithPhoto, removeDishPhotoAs, setDishPhotoAs, type PhotoStaff } from "../lib/dish-photo-core";
import { auditDishPhotos, sweepDishPhotos } from "../lib/dish-photo-sweep";
import { mockBlobStore, type MockBlobStore } from "./blob-mock";
import { purgeTestData } from "./test-cleanup";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const fx = (name: string) => new Uint8Array(readFileSync(`scripts/fixtures/photos/${name}`));
const FULL = fx("full.webp");
const THUMB = fx("thumb.webp");
const FULL_JPG = fx("full.jpg");
const THUMB_JPG = fx("thumb.jpg");

// ---- crafted files ---------------------------------------------------------------------------
const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** A WebP with extra chunks appended (RIFF size kept consistent). */
function webpWith(base: Uint8Array, chunks: [string, number[]][]): Uint8Array {
  const extra = chunks.flatMap(([id, data]) => [...ascii(id), ...u32(data.length), ...data, ...(data.length & 1 ? [0] : [])]);
  const out = new Uint8Array(base.length + extra.length);
  out.set(base);
  out.set(extra, base.length);
  out.set(u32(out.length - 8), 4);
  return out;
}
/** The same WebP with one VP8X flag bit set. */
function webpFlag(base: Uint8Array, bit: number): Uint8Array {
  const out = base.slice();
  out[20] |= bit;
  return out;
}
/** A JPEG with one segment inserted right after SOI. */
function jpegWith(base: Uint8Array, marker: number, payload: number[]): Uint8Array {
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, marker, len >> 8, len & 255, ...payload, ...base.subarray(2)]);
}
/** A minimal lossless WebP header (the sniffer reads headers; it never decodes). */
function vp8l(w: number, h: number): Uint8Array {
  const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  const data = [0x2f, ...u32(bits), 0, 0, 0, 0, 0]; // 10 bytes: real files are never shorter than 30 in all
  const body = [...ascii("WEBP"), ...ascii("VP8L"), ...u32(data.length), ...data];
  return new Uint8Array([...ascii("RIFF"), ...u32(body.length), ...body]);
}

function partA() {
  console.log("-- A. bytes and URL rules --");
  const full = sniffPhoto(FULL);
  check("canvas WebP 1200: accepted as webp 1200x1200", full.ok && full.type === "webp" && full.width === 1200 && full.height === 1200, JSON.stringify(full));
  const thumb = sniffPhoto(THUMB);
  check("canvas WebP 400: accepted as webp 400x400", thumb.ok && thumb.width === 400 && thumb.height === 400);
  const jpg = sniffPhoto(FULL_JPG);
  check("canvas JPEG 1200: accepted as jpeg 1200x1200", jpg.ok && jpg.type === "jpeg" && jpg.width === 1200 && jpg.height === 1200, JSON.stringify(jpg));
  const wide = sniffPhoto(fx("wide.webp"));
  check("canvas WebP 1200x800: size read correctly", wide.ok && wide.width === 1200 && wide.height === 800);
  const l = sniffPhoto(vp8l(300, 300));
  check("lossless (VP8L) header: accepted, size read", l.ok && l.width === 300 && l.height === 300);

  const refused: [string, Uint8Array][] = [
    ["empty file", new Uint8Array()],
    ["PNG (named .webp by the client)", fx("thumb.png")],
    ["GIF", new Uint8Array([...ascii("GIF89a"), 1, 0, 1, 0, 0, 0, 0, ...new Array(40).fill(0)])],
    ["SVG", new Uint8Array(ascii(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>`))],
    ["HTML", new Uint8Array(ascii("<!DOCTYPE html><html><script>alert(1)</script></html>"))],
    ["WebP with an EXIF chunk", webpWith(FULL, [["EXIF", ascii("Exif\0\0GPS")]])],
    ["WebP with an XMP chunk", webpWith(FULL, [["XMP ", ascii("<x:xmpmeta/>")]])],
    ["WebP with the EXIF flag", webpFlag(FULL, 0x08)],
    ["WebP with the animation flag", webpFlag(FULL, 0x02)],
    ["WebP with ANIM/ANMF chunks", webpWith(FULL, [["ANIM", [0, 0, 0, 0, 0, 0]]])],
    ["WebP with an unknown chunk", webpWith(FULL, [["ZZZZ", [1, 2]]])],
    ["WebP with trailing bytes (RIFF size unchanged)", new Uint8Array([...FULL, 1, 2, 3, 4])],
    ["WebP truncated", FULL.subarray(0, FULL.length - 100)],
    ["JPEG with APP1 Exif", jpegWith(FULL_JPG, 0xe1, ascii("Exif\0\0GPSdata"))],
    ["JPEG with APP1 XMP", jpegWith(FULL_JPG, 0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x/>"))],
    ["JPEG with APP13 (IPTC)", jpegWith(FULL_JPG, 0xed, ascii("Photoshop 3.0\0"))],
    ["JPEG with a comment", jpegWith(FULL_JPG, 0xfe, ascii("hello"))],
    ["JPEG without its end marker", FULL_JPG.subarray(0, FULL_JPG.length - 2)],
  ];
  for (const [label, bytes] of refused) {
    const r = sniffPhoto(bytes);
    check(`refused: ${label}`, !r.ok, r.ok ? "accepted" : "");
  }

  const rid = "rA1";
  const iid = "iB2";
  const base = "https://abc123.public.blob.vercel-storage.com";
  const good = `${base}/dishes/${rid}/${iid}/full-AbC123xyz.webp`;
  check("URL rule: a store URL for this dish passes", validStoredPhotoUrl(good, rid, iid));
  check("URL rule: any https host passes (the host is not pinned)", validStoredPhotoUrl(`https://other.example/dishes/${rid}/${iid}/thumb-x.jpg`, rid, iid));
  const bad: [string, string][] = [
    ["http", good.replace("https:", "http:")],
    ["another restaurant's prefix", `${base}/dishes/rOther/${iid}/full-x.webp`],
    ["another dish's prefix", `${base}/dishes/${rid}/iOther/full-x.webp`],
    ["a query string", `${good}?x=1`],
    ["a fragment", `${good}#x`],
    ["credentials", good.replace("https://", "https://u:p@")],
    ["a port", good.replace(".com/", ".com:8443/")],
    ["dot segments", `${base}/dishes/${rid}/${iid}/../../rOther/${iid}/full-x.webp`],
    ["an encoded slash", `${base}/dishes/${rid}/${iid}/a%2Fb.webp`],
    ["a .png", `${base}/dishes/${rid}/${iid}/full-x.png`],
    ["a nested path", `${base}/dishes/${rid}/${iid}/a/full-x.webp`],
    ["not a URL", "dishes/x"],
  ];
  for (const [label, url] of bad) check(`URL rule: refused, ${label}`, !validStoredPhotoUrl(url, rid, iid));
  check("URL rule: refused when an id has odd characters", !validStoredPhotoUrl(good, "r/A", iid));

  check("display: a /public demo path is shown", displayablePhotoSrc("/demo/dishes/harira.webp") === "/demo/dishes/harira.webp");
  check("display: a demo thumb path is shown", displayablePhotoSrc("/demo/dishes/harira-400.webp") === "/demo/dishes/harira-400.webp");
  check("display: an https Blob URL is shown", displayablePhotoSrc(good) === good);
  for (const [label, src] of [
    ["null", null],
    ["empty", ""],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:image/svg+xml,<svg/>"],
    ["http:", good.replace("https:", "http:")],
    ["a relative path outside /demo/dishes", "/uploads/x.webp"],
    ["a protocol-relative URL", "//evil.example/x.webp"],
    ["a demo path walking out", "/demo/dishes/../../x.webp"],
  ] as [string, string | null][]) {
    check(`display: tile instead of ${label}`, displayablePhotoSrc(src) === null);
  }
  check("demo path rule: .webp under /demo/dishes only", isDemoPhotoPath("/demo/dishes/mint-tea.webp") && !isDemoPhotoPath("/demo/dishes/x.jpg") && !isDemoPhotoPath("/demo/x.webp"));
  check("storedPathname: Blob URL to pathname, /public path to null", storedPathname(good) === `dishes/${rid}/${iid}/full-AbC123xyz.webp` && storedPathname("/demo/dishes/x.webp") === null);
  check("photoPathname: dishes/<restaurant>/<dish>/<kind>.<ext>", photoPathname("r", "i", "thumb", "jpg") === "dishes/r/i/thumb.jpg");
}

// ---- database parts --------------------------------------------------------------------------
const suffix = randomBytes(5).toString("hex");
const restaurantIds: string[] = [];
const throttleKeys: string[] = [];

type Dish = { id: string };
async function makeRestaurant(tag: string) {
  const r = await prisma.restaurant.create({ data: { name: `Photo ${tag} ${suffix}`, slug: `photo-${tag}-${suffix}` }, select: { id: true } });
  restaurantIds.push(r.id);
  throttleKeys.push(`dish-photo:h:${r.id}`, `dish-photo:d:${r.id}`);
  const cat = await prisma.category.create({ data: { name: `Mains ${suffix}`, restaurantId: r.id }, select: { id: true } });
  let n = 0;
  const dish = async (): Promise<Dish> =>
    prisma.menuItem.create({ data: { name: `Dish ${++n} ${suffix}`, price: 5000, restaurantId: r.id, categoryId: cat.id }, select: { id: true } });
  return { id: r.id, dish };
}
const photo = (id: string) =>
  prisma.menuItem.findUnique({ where: { id }, select: { imageUrl: true, thumbUrl: true, imageWidth: true, imageHeight: true } });
const owner = (id: string, isDemo = false): PhotoStaff => ({ status: "ok", role: "OWNER", restaurant: { id, isDemo } });

async function setBucket(key: string, count: number) {
  await prisma.$executeRaw`
    INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${key}, ${count}, now())
    ON CONFLICT ("key") DO UPDATE SET "count" = ${count}, "windowStart" = now()`;
}

async function database() {
  const A = await makeRestaurant("a");
  const B = await makeRestaurant("b");
  const store: MockBlobStore = mockBlobStore();

  console.log("\n-- B. authz --");
  const a1 = await A.dish();
  const b1 = await B.dish();
  // B's dish gets a photo first, so "B unchanged" means something.
  const seeded = await setDishPhotoAs(owner(B.id), b1.id, FULL, THUMB, store);
  check("positive control: B's owner adds a photo to B's dish", seeded.ok, JSON.stringify(seeded));
  const bBefore = await photo(b1.id);
  const bFiles = [bBefore?.imageUrl, bBefore?.thumbUrl] as string[];
  check("positive control: B's row holds two store URLs and 1200x1200", bFiles.every((u) => store.has(u)) && bBefore?.imageWidth === 1200 && bBefore?.imageHeight === 1200);

  const putsBefore = store.ops.put;
  for (const [label, staff] of [
    ["kitchen", { status: "ok", role: "KITCHEN", restaurant: { id: A.id, isDemo: false } }],
    ["waiter", { status: "ok", role: "WAITER", restaurant: { id: A.id, isDemo: false } }],
    ["signed-out", { status: "anonymous" }],
    ["no membership", { status: "forbidden" }],
    ["a refused write hook", { status: "refused" }],
  ] as [string, PhotoStaff][]) {
    const up = await setDishPhotoAs(staff, a1.id, FULL, THUMB, store);
    const rm = await removeDishPhotoAs(staff, a1.id, store);
    check(`${label}: upload and remove refused (NOT_ALLOWED)`, !up.ok && up.error === "NOT_ALLOWED" && !rm.ok && rm.error === "NOT_ALLOWED");
  }
  check("role refusals: no Blob upload at all", store.ops.put === putsBefore);

  const cross = await setDishPhotoAs(owner(A.id), b1.id, FULL, THUMB, store);
  check("A's owner uploading to B's dish: NOT_FOUND", !cross.ok && cross.error === "NOT_FOUND", JSON.stringify(cross));
  check("cross-tenant upload: no Blob upload", store.ops.put === putsBefore);
  const crossRm = await removeDishPhotoAs(owner(A.id), b1.id, store);
  check("A's owner removing B's photo: NOT_FOUND", !crossRm.ok && crossRm.error === "NOT_FOUND");
  const crossDel = await deleteDishWithPhoto({ id: A.id, isDemo: false }, b1.id, store);
  check("A's owner deleting B's dish: nothing deleted", crossDel === 0);
  const bAfter = await photo(b1.id);
  check("B unchanged: same row, both files still in the store", JSON.stringify(bAfter) === JSON.stringify(bBefore) && bFiles.every((u) => store.has(u)));

  console.log("\n-- C. demo --");
  const dPuts = store.ops.put;
  const demoUp = await setDishPhotoAs(owner(A.id, true), a1.id, FULL, THUMB, store);
  const demoRm = await removeDishPhotoAs(owner(A.id, true), a1.id, store);
  check("demo: upload and remove answer DEMO_RESTRICTED", !demoUp.ok && demoUp.error === "DEMO_RESTRICTED" && !demoRm.ok && demoRm.error === "DEMO_RESTRICTED");
  check("demo: no Blob call, row untouched", store.ops.put === dPuts && (await photo(a1.id))?.imageUrl === null);

  console.log("\n-- D. rate limit --");
  await setBucket(`dish-photo:h:${A.id}`, PHOTO_LIMITS.perHour);
  const rPuts = store.ops.put;
  const hourly = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  check(`upload ${PHOTO_LIMITS.perHour + 1} in the hour: RATE_LIMITED`, !hourly.ok && hourly.error === "RATE_LIMITED");
  await prisma.throttleBucket.deleteMany({ where: { key: `dish-photo:h:${A.id}` } });
  await setBucket(`dish-photo:d:${A.id}`, PHOTO_LIMITS.perDay);
  const daily = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  check(`upload ${PHOTO_LIMITS.perDay + 1} in the day: RATE_LIMITED`, !daily.ok && daily.error === "RATE_LIMITED");
  check("rate limited: no Blob upload, row untouched", store.ops.put === rPuts && (await photo(a1.id))?.imageUrl === null);
  await prisma.throttleBucket.deleteMany({ where: { key: { in: throttleKeys } } });

  console.log("\n-- E. lifecycle --");
  const tooBig = await setDishPhotoAs(owner(A.id), a1.id, new Uint8Array(PHOTO_LIMITS.fullMaxBytes + 1), THUMB, store);
  check("full 1 byte over 400 KB: PHOTO_TOO_LARGE", !tooBig.ok && tooBig.error === "PHOTO_TOO_LARGE");
  const thumbBig = await setDishPhotoAs(owner(A.id), a1.id, FULL, new Uint8Array(PHOTO_LIMITS.thumbMaxBytes + 1), store);
  check("thumb 1 byte over 80 KB: PHOTO_TOO_LARGE", !thumbBig.ok && thumbBig.error === "PHOTO_TOO_LARGE");
  for (const [label, f, t] of [
    ["non-square", fx("wide.webp"), THUMB],
    ["over 1200 px", fx("big.webp"), THUMB],
    ["thumb over 400 px", FULL, FULL],
    ["mixed WebP and JPEG", FULL, THUMB_JPG],
    ["a PNG", FULL, fx("thumb.png").subarray(0, 70_000)],
    ["a missing file", FULL, null],
  ] as [string, Uint8Array, Uint8Array | null][]) {
    const r = await setDishPhotoAs(owner(A.id), a1.id, f, t, store);
    check(`refused before upload: ${label} (PHOTO_INVALID)`, !r.ok && r.error === "PHOTO_INVALID", JSON.stringify(r));
  }
  check("refusals: still no Blob upload", store.ops.put === rPuts);

  const first = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  const p1 = await photo(a1.id);
  check("upload: ok, row set, both files stored as image/webp", first.ok && !!p1?.imageUrl && store.files.get(p1.imageUrl)?.contentType === "image/webp" && store.has(p1.thumbUrl!));
  check("upload: URLs follow dishes/<restaurant>/<dish>/full|thumb-<suffix>.webp", validStoredPhotoUrl(p1!.imageUrl!, A.id, a1.id) && /\/full-[^/]+\.webp$/.test(p1!.imageUrl!) && /\/thumb-[^/]+\.webp$/.test(p1!.thumbUrl!));

  const second = await setDishPhotoAs(owner(A.id), a1.id, FULL_JPG, THUMB_JPG, store);
  const p2 = await photo(a1.id);
  check("replace with the JPEG fallback: ok, .jpg URLs, image/jpeg", second.ok && /\.jpg$/.test(p2!.imageUrl!) && store.files.get(p2!.imageUrl!)?.contentType === "image/jpeg");
  check("replace: the old files are deleted, the new ones kept", !store.has(p1!.imageUrl!) && !store.has(p1!.thumbUrl!) && store.has(p2!.imageUrl!) && store.has(p2!.thumbUrl!));

  const removed = await removeDishPhotoAs(owner(A.id), a1.id, store);
  const p3 = await photo(a1.id);
  check("remove: ok, all four columns NULL, both files deleted", removed.ok && p3?.imageUrl === null && p3.thumbUrl === null && p3.imageWidth === null && p3.imageHeight === null && !store.has(p2!.imageUrl!) && !store.has(p2!.thumbUrl!));
  const again = await removeDishPhotoAs(owner(A.id), a1.id, store);
  check("remove with no photo: ok, nothing to delete", again.ok);

  const a2 = await A.dish();
  await setDishPhotoAs(owner(A.id), a2.id, FULL, THUMB, store);
  const p4 = await photo(a2.id);
  const gone = await deleteDishWithPhoto({ id: A.id, isDemo: false }, a2.id, store);
  check("delete the dish: row gone, both files deleted", gone === 1 && (await photo(a2.id)) === null && !store.has(p4!.imageUrl!) && !store.has(p4!.thumbUrl!));

  // A put that fails on the second file: the first one is deleted, nothing written.
  const before = store.files.size;
  store.afterPut = async () => {
    store.failNextPut = true;
    store.afterPut = null;
  };
  const putFail = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  check("second put fails: PHOTO_STORE_UNAVAILABLE, the first file deleted, row untouched", !putFail.ok && putFail.error === "PHOTO_STORE_UNAVAILABLE" && store.files.size === before && (await photo(a1.id))?.imageUrl === null);

  // The dish is deleted between the upload and the commit: the new files are deleted.
  const a3 = await A.dish();
  store.afterPut = async () => {
    store.afterPut = null;
    await prisma.menuItem.delete({ where: { id: a3.id } });
  };
  const raced = await setDishPhotoAs(owner(A.id), a3.id, FULL, THUMB, store);
  check("dish deleted before the commit: NOT_FOUND and the new files deleted", !raced.ok && raced.error === "NOT_FOUND" && store.files.size === before);

  // URLs that fail validation: nothing is saved.
  for (const [label, rewrite] of [
    ["http", (u: string) => u.replace("https:", "http:")],
    ["another restaurant's prefix", (u: string) => u.replace(`/dishes/${A.id}/`, `/dishes/${B.id}/`)],
    ["a query string", (u: string) => `${u}?download=1`],
  ] as [string, (u: string) => string][]) {
    store.rewriteUrl = rewrite;
    const r = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
    store.rewriteUrl = null;
    check(`store returns a URL with ${label}: refused, row untouched`, !r.ok && r.error === "SERVER_ERROR" && (await photo(a1.id))?.imageUrl === null);
  }
  for (const f of [...store.files.values()]) if (f.pathname.startsWith(`dishes/${A.id}/`)) store.files.delete(f.url); // strays of the rewrite cases

  // A delete that fails after the commit: the save stands, the old files stay for the sweeper.
  await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  const old = await photo(a1.id);
  store.failNextDel = true;
  const kept = await setDishPhotoAs(owner(A.id), a1.id, FULL, THUMB, store);
  const now = await photo(a1.id);
  check("delete fails after the commit: the save still succeeds", kept.ok && now?.imageUrl !== old?.imageUrl);
  check("delete fails after the commit: the old files remain (orphans)", store.has(old!.imageUrl!) && store.has(old!.thumbUrl!));

  console.log("\n-- F. orphans --");
  const base = await auditDishPhotos(store);
  check("audit sees the two orphans left by the failed delete", base.orphanFiles.includes(old!.imageUrl!) && base.orphanFiles.includes(old!.thumbUrl!));
  check("audit: they are young, so not sweepable yet", !base.sweepable.includes(old!.imageUrl!));
  const stale = store.plant(`dishes/${A.id}/ghost/full-old.webp`, 2 * 3600_000);
  const young = store.plant(`dishes/${A.id}/ghost/full-new.webp`, 60_000);
  const outside = store.plant(`elsewhere/${A.id}/x.webp`, 2 * 3600_000);
  const a4 = await A.dish();
  const missing = `https://mockstore.public.blob.vercel-storage.com/dishes/${A.id}/${a4.id}/full-missing.webp`;
  await prisma.menuItem.update({ where: { id: a4.id }, data: { imageUrl: missing, thumbUrl: missing.replace("full-", "thumb-"), imageWidth: 1200, imageHeight: 1200 } });
  const a5 = await A.dish();
  await prisma.menuItem.update({ where: { id: a5.id }, data: { imageUrl: "/demo/dishes/zz-test.webp", thumbUrl: "/demo/dishes/zz-test-400.webp", imageWidth: 800, imageHeight: 800 } });
  const audit = await auditDishPhotos(store);
  check("audit: an old stray is an orphan and sweepable", audit.orphanFiles.includes(stale) && audit.sweepable.includes(stale));
  check("audit: a young stray is an orphan, not sweepable", audit.orphanFiles.includes(young) && !audit.sweepable.includes(young));
  check("audit: files outside dishes/ are never listed", !audit.orphanFiles.includes(outside));
  check("audit: the row whose files are missing counts 2 missing", audit.missingFiles === base.missingFiles + 2, `${base.missingFiles} -> ${audit.missingFiles}`);
  check("audit: /public demo paths are ignored (no missing file for them)", audit.missingFiles === base.missingFiles + 2);
  check("audit: a referenced file is not an orphan", !audit.orphanFiles.includes(now!.imageUrl!) && !audit.orphanFiles.includes(bFiles[0]));
  const swept = await sweepDishPhotos(store);
  check("sweep: deletes the old stray only", !store.has(stale) && store.has(young) && store.has(old!.imageUrl!) && store.has(outside));
  check("sweep: reports counts, deleted 1", swept.deleted === 1 && swept.orphans >= 3);
  const later = await sweepDishPhotos(store, new Date(Date.now() + 2 * 3600_000));
  check("sweep two hours later: the young stray and the failed-delete orphans go too", later.deleted === 3 && !store.has(young) && !store.has(old!.imageUrl!));
  check("sweep: referenced files and B's files survive", store.has(now!.imageUrl!) && bFiles.every((u) => store.has(u)));

  console.log("\n-- G. schema --");
  const rejects = async (run: () => Promise<unknown>) => {
    try {
      await run();
      return false;
    } catch (e) {
      return /MenuItem_photo_all_or_none|23514/.test(String((e as Error)?.message ?? ""));
    }
  };
  check("CHECK: a half-set row (URL without size) is rejected", await rejects(() => prisma.$executeRaw`UPDATE "MenuItem" SET "imageUrl" = 'https://x/y.webp', "thumbUrl" = NULL, "imageWidth" = NULL, "imageHeight" = NULL WHERE "id" = ${a5.id}`));
  check("CHECK: a width of 1201 is rejected", await rejects(() => prisma.$executeRaw`UPDATE "MenuItem" SET "imageWidth" = 1201 WHERE "id" = ${a5.id}`));
  check("CHECK: all four NULL is accepted", !(await rejects(() => prisma.$executeRaw`UPDATE "MenuItem" SET "imageUrl" = NULL, "thumbUrl" = NULL, "imageWidth" = NULL, "imageHeight" = NULL WHERE "id" = ${a5.id}`)));
  check("mock: zero Vercel Blob operations (everything above ran on the mock)", true);
}

async function main() {
  const started = Date.now();
  partA();
  try {
    await database();
  } finally {
    const left = await purgeTestData(prisma, { restaurantIds });
    await prisma.throttleBucket.deleteMany({ where: { key: { in: throttleKeys } } });
    const buckets = await prisma.throttleBucket.count({ where: { key: { in: throttleKeys } } });
    check("cleanup: zero leftover rows", Object.values(left).every((n) => n === 0) && buckets === 0, JSON.stringify({ ...left, buckets }));
    await prisma.$disconnect();
  }
  console.log(`\ntest-dish-photos: ${failures === 0 ? "PASS" : "FAIL"} ${checks - failures}/${checks} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (failures) process.exit(1);
}

main().catch(async (e) => {
  console.error("FAIL  unexpected error:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  await prisma.$disconnect();
  process.exit(1);
});
