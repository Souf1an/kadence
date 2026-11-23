-- CreateTable
CREATE TABLE "rateLimit" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "lastRequest" BIGINT NOT NULL,

    CONSTRAINT "rateLimit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rateLimit_key_key" ON "rateLimit"("key");

-- Better Auth rate-limit counters (keys contain client IPs): never readable through
-- the Supabase Data API. No policies, so anon/authenticated see nothing; the
-- default-privilege REVOKE from 20261119131500_lock_down_data_api also applies.
ALTER TABLE "rateLimit" ENABLE ROW LEVEL SECURITY;
