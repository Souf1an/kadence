// What a stranger with only the publishable key can do, from the dev .env (quick look, no prompts):
//   npx tsx --env-file=.env scripts/check-realtime-outside.ts
// Production uses scripts/prod/final-check.ts instead. A timeout is never a refusal.
import { apiVerdict, keyAccepted, outside, privateVerdict, publicVerdict } from "./prod/outside";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key?.startsWith("sb_publishable_")) throw new Error("set NEXT_PUBLIC_SUPABASE_URL and a publishable key (sb_publishable_...)");
  console.log(`project ${new URL(url).hostname.slice(0, 4)}…`);
  if (!(await keyAccepted(url, key))) throw new Error("the project does not accept this key (or does not answer)");
  const seen = await outside(url, key);
  const results = [publicVerdict(seen.publicJoin), privateVerdict(seen.privateJoin), apiVerdict(seen.api.http, seen.api.code, true)];
  console.log(`public channel refused:  ${results[0]}  (${seen.publicJoin.status}; messages delivered: ${seen.publicJoin.delivered})`);
  console.log(`private channel refused: ${results[1]}  (${seen.privateJoin.status})`);
  console.log(`Data API closed:         ${results[2]}  (HTTP ${seen.api.http}, code ${seen.api.code}; this look does not check the database itself)`);
  process.exit(results.every((r) => r === "PASS") ? 0 : 1);
}
main().catch((e: Error) => {
  console.error(`could not check: ${e.message.slice(0, 160)}`);
  process.exit(2);
});
