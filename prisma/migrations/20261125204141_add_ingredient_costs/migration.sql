-- AlterTable
ALTER TABLE "Ingredient" ADD COLUMN     "avgCostMicro" BIGINT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "costComplete" BOOLEAN;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "unitCostMicro" BIGINT,
ADD COLUMN     "valueCentimes" BIGINT;

-- ---- Added by hand ----------------------------------------------------------------------
-- Columns only (no new table, so no RLS change). Units: avgCostMicro and unitCostMicro are
-- MICRO-centimes (1e-6 centime) per BASE unit (g, ml, piece); valueCentimes is centimes.

-- Average cost: NULL = unknown; otherwise 1 .. 1e18 (the largest possible restock price per base
-- unit is 999,999,999 centimes for 0.001 unit = 9.99999999e17 micro-centimes, below 1e18).
ALTER TABLE "Ingredient" ADD CONSTRAINT "Ingredient_avgCostMicro_range"
  CHECK ("avgCostMicro" IS NULL OR ("avgCostMicro" > 0 AND "avgCostMicro" <= 1000000000000000000));

-- Snapshot value: NULL = unknown; otherwise 0 .. 2^53-1 (stays a safe JavaScript integer).
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_valueCentimes_range"
  CHECK ("valueCentimes" IS NULL OR ("valueCentimes" >= 0 AND "valueCentimes" <= 9007199254740991));

-- The average used for the snapshot: same range as avgCostMicro.
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_unitCostMicro_range"
  CHECK ("unitCostMicro" IS NULL OR ("unitCostMicro" > 0 AND "unitCostMicro" <= 1000000000000000000));

-- Both snapshot columns are set together (known cost) or both NULL (unknown), and only on
-- CONSUMPTION and WASTE movements.
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_value_pair"
  CHECK (("valueCentimes" IS NULL) = ("unitCostMicro" IS NULL));
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_value_types"
  CHECK ("valueCentimes" IS NULL OR "type" IN ('CONSUMPTION', 'WASTE'));
