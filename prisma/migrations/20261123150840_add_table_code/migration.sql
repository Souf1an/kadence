-- Add a random per-table code for customer URLs. Existing rows need a value,
-- so: add nullable, backfill, then enforce NOT NULL and uniqueness.

-- 1. Add the column, nullable for now.
ALTER TABLE "DiningTable" ADD COLUMN "code" TEXT;

-- 2. Backfill existing tables with 12 hex characters (48 random bits).
--    gen_random_uuid() is built into PostgreSQL 13+, so no extension is needed.
UPDATE "DiningTable"
SET "code" = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
WHERE "code" IS NULL;

-- 3. Every row has a code now.
ALTER TABLE "DiningTable" ALTER COLUMN "code" SET NOT NULL;

-- 4. Codes are globally unique (same index name Prisma would generate).
CREATE UNIQUE INDEX "DiningTable_code_key" ON "DiningTable"("code");
