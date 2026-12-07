// Dish photos, server core (plan: kadence-handoff/proposals/dish-photos.md). Plain module, NOT
// "use server": the actions in lib/dish-photos.ts pass it the result of getOwnerContextForWrite, and
// scripts/test-dish-photos.ts calls it with fake staff contexts and an in-memory store. Errors are codes.
//
// Upload, in order (each step refuses before the next costs anything):
//   1. OWNER of this restaurant only (the role is checked again here); demo restaurants: DEMO_RESTRICTED.
//   2. Sizes from the request (full <= 400 KB, thumb <= 80 KB), before any parsing.
//   3. The real type and size from the bytes (lib/photo-bytes.ts): square, full <= 1200, thumb <= 400,
//      both the same type.
//   4. Rate limit per restaurant: 30 an hour and 200 a day (ThrottleBucket, database clock).
//   5. The dish must belong to this restaurant (one read), so a foreign id never costs a Blob upload.
//   6. put() both files, then check the returned URLs (lib/dish-photo-rules.ts validStoredPhotoUrl).
//   7. One transaction: restaurant gate first (the lock rule), the dish row locked FOR UPDATE (two
//      replaces of one dish serialize, so neither loses track of the other's files), the old URLs read,
//      the four columns written.
//   8. AFTER the commit, the old files are deleted. If anything fails after the put, the NEW files are
//      deleted instead. A delete that fails is left to the daily sweeper (lib/dish-photo-sweep.ts).
// Remove a photo and delete a dish follow the same order: commit first, then delete the files.
import { prisma } from "@/lib/prisma";
import { takeToken } from "@/lib/throttle";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS, transactionLimitDetail } from "@/lib/tx-options";
import { demoResettingCode, gateRestaurant } from "@/lib/restaurant-lock";
import { sniffPhoto } from "@/lib/photo-bytes";
import type { BlobStore } from "@/lib/blob-store";
import { PHOTO_LIMITS, isStoredPhotoUrl, photoPathname, validStoredPhotoUrl } from "@/lib/dish-photo-rules";

export type PhotoError =
  | "NOT_ALLOWED"
  | "NOT_FOUND"
  | "DEMO_RESTRICTED"
  | "DEMO_RESETTING"
  | "RATE_LIMITED"
  | "PHOTO_TOO_LARGE"
  | "PHOTO_INVALID"
  | "PHOTO_STORE_UNAVAILABLE"
  | "SERVER_ERROR";
export type PhotoResult = { ok: true } | { ok: false; error: PhotoError };

export type PhotoStaff =
  | { status: "anonymous" | "forbidden" | "refused" }
  | { status: "ok"; role: string; restaurant: { id: string; isDemo: boolean } };

type Owner = { restaurant: { id: string; isDemo: boolean } };
type Photo = { imageUrl: string | null; thumbUrl: string | null };

const fail = (error: PhotoError): PhotoResult => ({ ok: false, error });

function ownerOf(staff: PhotoStaff): Owner | PhotoResult {
  if (staff.status !== "ok" || staff.role !== "OWNER") return fail("NOT_ALLOWED");
  if (staff.restaurant.isDemo) return fail("DEMO_RESTRICTED");
  return staff;
}
const isResult = (x: Owner | PhotoResult): x is PhotoResult => "ok" in x;

/** Name and code only (plus, for P2028, the limit line): Prisma, pg and Blob messages can contain query details or URLs. */
function logFailure(label: string, error: unknown) {
  const e = error as { name?: string; code?: string };
  console.error(`${label} failed`, { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
}

/** Deletes Blob files (https URLs only; /public demo paths are never touched). Never throws. */
export async function deletePhotoFiles(store: BlobStore, urls: (string | null | undefined)[], label = "dish photo delete"): Promise<boolean> {
  const stored = urls.filter((u): u is string => !!u && isStoredPhotoUrl(u));
  if (stored.length === 0) return true;
  try {
    await store.del(stored);
    return true;
  } catch (error) {
    logFailure(label, error); // the sweeper removes them later
    return false;
  }
}

/** The per-restaurant upload budget: 30 an hour, then 200 a day (both on the database clock). */
export async function photoUploadAllowed(restaurantId: string): Promise<boolean> {
  if (!(await takeToken(`dish-photo:h:${restaurantId}`, PHOTO_LIMITS.perHour, 3600))) return false;
  return takeToken(`dish-photo:d:${restaurantId}`, PHOTO_LIMITS.perDay, 86_400);
}

export async function setDishPhotoAs(
  staff: PhotoStaff,
  itemId: unknown,
  full: Uint8Array | null,
  thumb: Uint8Array | null,
  store: BlobStore,
): Promise<PhotoResult> {
  const owner = ownerOf(staff);
  if (isResult(owner)) return owner;
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 64) return fail("NOT_FOUND");
  if (!full || !thumb || full.length === 0 || thumb.length === 0) return fail("PHOTO_INVALID");
  if (full.length > PHOTO_LIMITS.fullMaxBytes || thumb.length > PHOTO_LIMITS.thumbMaxBytes) return fail("PHOTO_TOO_LARGE");

  const f = sniffPhoto(full);
  const t = sniffPhoto(thumb);
  if (!f.ok || !t.ok || f.type !== t.type) return fail("PHOTO_INVALID");
  if (f.width !== f.height || t.width !== t.height) return fail("PHOTO_INVALID");
  if (f.width > PHOTO_LIMITS.fullMaxSide || t.width > PHOTO_LIMITS.thumbMaxSide) return fail("PHOTO_INVALID");

  const restaurantId = owner.restaurant.id;
  if (!(await photoUploadAllowed(restaurantId))) return fail("RATE_LIMITED");
  const dish = await prisma.menuItem.findFirst({ where: { id: itemId, restaurantId }, select: { id: true } });
  if (!dish) return fail("NOT_FOUND");

  const ext = f.type === "webp" ? "webp" : "jpg";
  const contentType = f.type === "webp" ? "image/webp" : "image/jpeg";
  const uploaded: string[] = [];
  let urls: { full: string; thumb: string };
  try {
    const a = await store.put(photoPathname(restaurantId, itemId, "full", ext), full, contentType);
    uploaded.push(a.url);
    const b = await store.put(photoPathname(restaurantId, itemId, "thumb", ext), thumb, contentType);
    uploaded.push(b.url);
    urls = { full: a.url, thumb: b.url };
  } catch (error) {
    logFailure("dish photo put", error);
    await deletePhotoFiles(store, uploaded);
    return fail("PHOTO_STORE_UNAVAILABLE");
  }
  if (!validStoredPhotoUrl(urls.full, restaurantId, itemId) || !validStoredPhotoUrl(urls.thumb, restaurantId, itemId)) {
    logFailure("dish photo URL check", { name: "UnexpectedBlobUrl" }); // never the URL itself
    await deletePhotoFiles(store, uploaded);
    return fail("SERVER_ERROR");
  }

  let old: Photo | null;
  try {
    old = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx);
      await gateRestaurant(tx, restaurantId, "share", owner.restaurant.isDemo); // FIRST lock (lib/restaurant-lock.ts)
      const [row] = await tx.$queryRaw<Photo[]>`
        SELECT "imageUrl", "thumbUrl" FROM "MenuItem"
        WHERE "id" = ${itemId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
      if (!row) return null;
      await tx.menuItem.updateMany({
        where: { id: itemId, restaurantId },
        data: { imageUrl: urls.full, thumbUrl: urls.thumb, imageWidth: f.width, imageHeight: f.height },
      });
      return row;
    }, STAFF_TX_OPTIONS);
  } catch (error) {
    await deletePhotoFiles(store, uploaded);
    const resetting = await demoResettingCode(error, restaurantId);
    if (resetting) return fail(resetting);
    logFailure("setDishPhoto", error);
    return fail("SERVER_ERROR");
  }
  if (!old) {
    await deletePhotoFiles(store, uploaded); // the dish was deleted between the read and the write
    return fail("NOT_FOUND");
  }
  await deletePhotoFiles(store, [old.imageUrl, old.thumbUrl]);
  return { ok: true };
}

export async function removeDishPhotoAs(staff: PhotoStaff, itemId: unknown, store: BlobStore): Promise<PhotoResult> {
  const owner = ownerOf(staff);
  if (isResult(owner)) return owner;
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 64) return fail("NOT_FOUND");
  const restaurantId = owner.restaurant.id;
  let old: Photo | null;
  try {
    old = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx);
      await gateRestaurant(tx, restaurantId, "share", owner.restaurant.isDemo);
      const [row] = await tx.$queryRaw<Photo[]>`
        SELECT "imageUrl", "thumbUrl" FROM "MenuItem"
        WHERE "id" = ${itemId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
      if (!row) return null;
      await tx.menuItem.updateMany({
        where: { id: itemId, restaurantId },
        data: { imageUrl: null, thumbUrl: null, imageWidth: null, imageHeight: null },
      });
      return row;
    }, STAFF_TX_OPTIONS);
  } catch (error) {
    const resetting = await demoResettingCode(error, restaurantId);
    if (resetting) return fail(resetting);
    logFailure("removeDishPhoto", error);
    return fail("SERVER_ERROR");
  }
  if (!old) return fail("NOT_FOUND");
  await deletePhotoFiles(store, [old.imageUrl, old.thumbUrl]);
  return { ok: true };
}

/**
 * Deletes a dish of this restaurant (lib/menu-items.ts deleteItem, after its OWNER check) and then its
 * photo files. Returns the number of dishes deleted (0 = not found). Throws database errors (the
 * caller maps them, as before); the file delete never throws.
 */
export async function deleteDishWithPhoto(restaurant: { id: string; isDemo: boolean }, itemId: string, store: BlobStore): Promise<number> {
  // Order lines keep their copied name and price; their link to the dish is cleared. A transaction
  // only for the gate: that cascade touches order lines a running demo reset may already hold, while
  // the reset still needs this dish (lib/restaurant-lock.ts).
  const result = await prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurant.id, "share", restaurant.isDemo); // FIRST row lock; nothing unless a demo
    // Locked like the photo writes, so a replace running at the same moment finishes first and this
    // reads the URLs it wrote.
    const [photo] = await tx.$queryRaw<Photo[]>`
      SELECT "imageUrl", "thumbUrl" FROM "MenuItem"
      WHERE "id" = ${itemId} AND "restaurantId" = ${restaurant.id} FOR UPDATE`;
    const count = (await tx.menuItem.deleteMany({ where: { id: itemId, restaurantId: restaurant.id } })).count;
    return { count, photo };
  }, STAFF_TX_OPTIONS);
  if (result.count > 0 && result.photo) await deletePhotoFiles(store, [result.photo.imageUrl, result.photo.thumbUrl]);
  return result.count;
}
