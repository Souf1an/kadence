-- Order: when the order entered its current status (kitchen board tempo, slice 3).
-- Nullable, no default, no backfill: a metadata-only change (no table rewrite, a brief lock).
-- NULL means the order has not moved yet; the board then uses "createdAt".
ALTER TABLE "Order" ADD COLUMN "statusChangedAt" TIMESTAMP(3);
