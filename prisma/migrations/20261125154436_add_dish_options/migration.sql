-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "note" TEXT;

-- CreateTable
CREATE TABLE "OptionGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "menuItemId" TEXT NOT NULL,

    CONSTRAINT "OptionGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OptionChoice" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priceDelta" INTEGER NOT NULL DEFAULT 0,
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "groupId" TEXT NOT NULL,

    CONSTRAINT "OptionChoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OptionGroupTranslation" (
    "id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,

    CONSTRAINT "OptionGroupTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OptionChoiceTranslation" (
    "id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "choiceId" TEXT NOT NULL,

    CONSTRAINT "OptionChoiceTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItemChoice" (
    "id" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "choiceName" TEXT NOT NULL,
    "priceDelta" INTEGER NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "optionChoiceId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "OrderItemChoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OptionGroup_menuItemId_idx" ON "OptionGroup"("menuItemId");

-- CreateIndex
CREATE INDEX "OptionChoice_groupId_idx" ON "OptionChoice"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "OptionGroupTranslation_groupId_locale_key" ON "OptionGroupTranslation"("groupId", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "OptionChoiceTranslation_choiceId_locale_key" ON "OptionChoiceTranslation"("choiceId", "locale");

-- CreateIndex
CREATE INDEX "OrderItemChoice_orderItemId_idx" ON "OrderItemChoice"("orderItemId");

-- CreateIndex
CREATE INDEX "OrderItemChoice_optionChoiceId_idx" ON "OrderItemChoice"("optionChoiceId");

-- AddForeignKey
ALTER TABLE "OptionGroup" ADD CONSTRAINT "OptionGroup_menuItemId_fkey" FOREIGN KEY ("menuItemId") REFERENCES "MenuItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OptionChoice" ADD CONSTRAINT "OptionChoice_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "OptionGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OptionGroupTranslation" ADD CONSTRAINT "OptionGroupTranslation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "OptionGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OptionChoiceTranslation" ADD CONSTRAINT "OptionChoiceTranslation_choiceId_fkey" FOREIGN KEY ("choiceId") REFERENCES "OptionChoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItemChoice" ADD CONSTRAINT "OrderItemChoice_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItemChoice" ADD CONSTRAINT "OrderItemChoice_optionChoiceId_fkey" FOREIGN KEY ("optionChoiceId") REFERENCES "OptionChoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---- Added by hand ----------------------------------------------------------------------
-- Supabase Data API lock-down (HANDOFF section 8, item 2): every new table gets RLS in the
-- same migration. No policies: only the table-owning role used by Prisma can read or write.
ALTER TABLE "OptionGroup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OptionChoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OptionGroupTranslation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OptionChoiceTranslation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrderItemChoice" ENABLE ROW LEVEL SECURITY;

-- Prices can never go negative, even if application code has a bug. Prisma's schema cannot
-- express CHECK constraints; it does not drop them either (verified with migrate diff).
ALTER TABLE "OptionChoice" ADD CONSTRAINT "OptionChoice_priceDelta_range"
  CHECK ("priceDelta" >= 0 AND "priceDelta" <= 9999999);
ALTER TABLE "OrderItemChoice" ADD CONSTRAINT "OrderItemChoice_priceDelta_nonnegative"
  CHECK ("priceDelta" >= 0);
