// Dish photos: orphans in both directions (plan section 5, "No orphans").
//
//   - Blob files under dishes/ that no MenuItem row references (a delete that failed, a crash between
//     put() and the commit). The sweeper deletes them once they are older than an hour, so an upload in
//     flight is never swept.
//   - Rows whose Blob URL is not in the store (reported only; the page then shows the tinted tile).
// /public demo paths (/demo/dishes/...) are not Blob files: they are ignored in both directions.
// Files are compared by pathname, never by host, so a change of Blob domain cannot create false orphans.
//
// Cost: one listing of dishes/ (one advanced operation per 1000 files) and one database read. Deletes
// are free of charge on Vercel Blob.
import { prisma } from "@/lib/prisma";
import type { BlobStore } from "@/lib/blob-store";
import { PHOTO_PREFIX, storedPathname } from "@/lib/dish-photo-rules";

export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000;

export type PhotoAudit = {
  listed: number;
  referenced: number;
  orphanFiles: string[]; // Blob URLs with no row (any age)
  sweepable: string[]; // the orphan files older than the minimum age
  missingFiles: number; // row URLs (https) whose file is not in the store
};

export async function auditDishPhotos(store: BlobStore, now = new Date(), minAgeMs = SWEEP_MIN_AGE_MS): Promise<PhotoAudit> {
  // The listing first, then the rows: a photo saved in between is in the rows, never a false orphan.
  const files = await store.list(PHOTO_PREFIX);
  const rows = await prisma.menuItem.findMany({
    where: { OR: [{ imageUrl: { startsWith: "https://" } }, { thumbUrl: { startsWith: "https://" } }] },
    select: { imageUrl: true, thumbUrl: true },
  });
  const referenced = new Set<string>();
  for (const r of rows) {
    for (const u of [r.imageUrl, r.thumbUrl]) {
      const p = u ? storedPathname(u) : null;
      if (p) referenced.add(p);
    }
  }
  const present = new Set(files.map((f) => f.pathname));
  const orphans = files.filter((f) => !referenced.has(f.pathname));
  return {
    listed: files.length,
    referenced: referenced.size,
    orphanFiles: orphans.map((f) => f.url),
    sweepable: orphans.filter((f) => now.getTime() - f.uploadedAt.getTime() > minAgeMs).map((f) => f.url),
    missingFiles: [...referenced].filter((p) => p.startsWith(PHOTO_PREFIX) && !present.has(p)).length,
  };
}

/** Deletes the sweepable orphans. Returns the counts only (never URLs), for the cron's log line. */
export async function sweepDishPhotos(store: BlobStore, now = new Date()) {
  const audit = await auditDishPhotos(store, now);
  if (audit.sweepable.length > 0) await store.del(audit.sweepable);
  return {
    listed: audit.listed,
    orphans: audit.orphanFiles.length,
    deleted: audit.sweepable.length,
    missing: audit.missingFiles,
  };
}
