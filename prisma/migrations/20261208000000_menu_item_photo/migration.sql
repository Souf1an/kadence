-- Dish photo: two pre-sized WebP (or JPEG fallback) files stored outside Postgres (Vercel Blob, or the
-- demo's static folder); only their URLs and pixel size live here. Nullable, no default, no backfill:
-- a metadata-only change. URLs are validated in the server action, not here.
ALTER TABLE "MenuItem"
  ADD COLUMN "imageUrl"    TEXT,
  ADD COLUMN "thumbUrl"    TEXT,
  ADD COLUMN "imageWidth"  INTEGER,
  ADD COLUMN "imageHeight" INTEGER;

-- All four set or all four NULL; the full image at most 1200 px on each side.
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_photo_all_or_none" CHECK (
  ("imageUrl" IS NULL AND "thumbUrl" IS NULL AND "imageWidth" IS NULL AND "imageHeight" IS NULL)
  OR ("imageUrl" IS NOT NULL AND "thumbUrl" IS NOT NULL
      AND "imageWidth" BETWEEN 1 AND 1200 AND "imageHeight" BETWEEN 1 AND 1200)
);
