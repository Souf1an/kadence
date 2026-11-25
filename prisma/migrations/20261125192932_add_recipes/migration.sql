-- AlterEnum
ALTER TYPE "StockMovementType" ADD VALUE 'CONSUMPTION';

-- AlterTable
ALTER TABLE "Restaurant" ADD COLUMN     "autoHideOutOfStock" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "RecipeLine" (
    "id" TEXT NOT NULL,
    "menuItemId" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "quantity" BIGINT NOT NULL,

    CONSTRAINT "RecipeLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChoiceRecipeLine" (
    "id" TEXT NOT NULL,
    "optionChoiceId" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "quantity" BIGINT NOT NULL,

    CONSTRAINT "ChoiceRecipeLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecipeLine_ingredientId_idx" ON "RecipeLine"("ingredientId");

-- CreateIndex
CREATE UNIQUE INDEX "RecipeLine_menuItemId_ingredientId_key" ON "RecipeLine"("menuItemId", "ingredientId");

-- CreateIndex
CREATE INDEX "ChoiceRecipeLine_ingredientId_idx" ON "ChoiceRecipeLine"("ingredientId");

-- CreateIndex
CREATE UNIQUE INDEX "ChoiceRecipeLine_optionChoiceId_ingredientId_key" ON "ChoiceRecipeLine"("optionChoiceId", "ingredientId");

-- CreateIndex
CREATE INDEX "StockMovement_orderId_idx" ON "StockMovement"("orderId");

-- AddForeignKey
ALTER TABLE "RecipeLine" ADD CONSTRAINT "RecipeLine_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "MenuItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeLine" ADD CONSTRAINT "RecipeLine_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChoiceRecipeLine" ADD CONSTRAINT "ChoiceRecipeLine_optionChoiceId_fkey" FOREIGN KEY ("optionChoiceId") REFERENCES "OptionChoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChoiceRecipeLine" ADD CONSTRAINT "ChoiceRecipeLine_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Added by hand ----------------------------------------------------------------------
-- Note: nothing in this migration USES the new enum value 'CONSUMPTION'. Postgres (12+) allows
-- ALTER TYPE ... ADD VALUE inside a transaction, but a new value cannot be used before that
-- transaction commits ("unsafe use of new value"), so this file must never reference it.

-- Supabase Data API lock-down (HANDOFF section 8, item 2): RLS on every new table, same migration.
ALTER TABLE "RecipeLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ChoiceRecipeLine" ENABLE ROW LEVEL SECURITY;

-- Quantities per portion, in thousandths of the base unit: positive and at most 1,000,000 base
-- units (lib/inventory-units.ts MAX_QUANTITY), even if application code has a bug.
ALTER TABLE "RecipeLine" ADD CONSTRAINT "RecipeLine_quantity_range"
  CHECK ("quantity" > 0 AND "quantity" <= 1000000000);
ALTER TABLE "ChoiceRecipeLine" ADD CONSTRAINT "ChoiceRecipeLine_quantity_range"
  CHECK ("quantity" > 0 AND "quantity" <= 1000000000);
