-- CreateTable
CREATE TABLE "ThrottleBucket" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "windowStart" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ThrottleBucket_pkey" PRIMARY KEY ("key")
);

-- Hand-written, same migration (HANDOFF section 8, item 2): every new table enables RLS.
ALTER TABLE "ThrottleBucket" ENABLE ROW LEVEL SECURITY;

-- Hand-written: Prisma's schema cannot express CHECK constraints.
ALTER TABLE "ThrottleBucket" ADD CONSTRAINT "ThrottleBucket_count_nonnegative" CHECK ("count" >= 0);
