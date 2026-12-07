// npm run check:photos: dish photo orphans in both directions, READ-ONLY (lib/dish-photo-sweep.ts).
//   - files under dishes/ in the Blob store that no MenuItem row references;
//   - rows whose https photo URL has no file in the store.
// /public demo paths (/demo/dishes/...) are not Blob files and are ignored.
// Exits 1 when either list is non-empty, 2 when the store or the database cannot be read.
//
//   npm run check:photos
//
// Local only, with the DEV store's BLOB_READ_WRITE_TOKEN (.env). The production store's credential is
// never on a local machine: on production the daily keep-alive cron logs the same counts
// ("dish-photo sweep"). Cost: one listing (an advanced Blob operation per 1000 files); not a verify
// step for that reason. Prints counts and pathnames only, never the store host or a token.
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { vercelBlobStore } from "../lib/blob-store";
import { auditDishPhotos } from "../lib/dish-photo-sweep";

async function main() {
  if (process.env.VERCEL) {
    console.error("STOP  check:photos runs locally against the dev store only");
    process.exit(2);
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error("STOP  BLOB_READ_WRITE_TOKEN (the dev store kadence-dev) is not set in .env");
    process.exit(2);
  }
  // The database this compares against: the dev store is shared by Supabase dev and the local test
  // database, so files saved through the other one appear here as orphans. Say which one this is.
  const db = new URL(process.env.DATABASE_URL ?? "postgres://unknown/");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname);
  console.log(`database: ${local ? "LOCAL" : "remote (Supabase dev)"}`);
  const audit = await auditDishPhotos(vercelBlobStore);
  const path = (u: string) => new URL(u).pathname;
  console.log(`files listed ${audit.listed}, referenced by rows ${audit.referenced}`);
  console.log(`orphan files ${audit.orphanFiles.length} (older than an hour: ${audit.sweepable.length})`);
  for (const u of audit.orphanFiles.slice(0, 20)) console.log(`  orphan ${path(u)}`);
  console.log(`rows with a missing file ${audit.missingFiles}`);
  const ok = audit.orphanFiles.length === 0 && audit.missingFiles === 0;
  console.log(ok ? "PASS  no dish photo orphans" : "FAIL  dish photo orphans found");
  process.exitCode = ok ? 0 : 1;
}

main()
  .catch((error: { name?: string; code?: string }) => {
    console.error("check:photos could not run", { name: error?.name, code: error?.code });
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
