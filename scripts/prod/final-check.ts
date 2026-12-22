// The last check, read-only: public channel refused, a stranger refused on the private channel, Data API
// closed, and the database at the last step. You run it yourself:
//   npx tsx scripts/prod/final-check.ts
// Hidden prompt for the connection (only SELECTs); refuses any project but cpqd…; asks for the publishable
// key. A timeout is never a pass. Exit 0 only when everything passes.
import pg from "pg";
import { askConnection, readState, REHEARSE_FLAG, scrub, stageOf, terminal } from "./core";
import { apiVerdict, keyAccepted, outside, privateVerdict, publicVerdict, type Verdict } from "./outside";

async function main(): Promise<number> {
  const ask = terminal();
  const { url, ref } = await askConnection(ask, process.argv.includes(REHEARSE_FLAG));
  const key = await ask.visible("Paste the publishable key (sb_publishable_…, it is public), then Enter: ");
  if (!key.startsWith("sb_publishable_")) throw new Error("that is not a publishable key");
  const api = `https://${ref}.supabase.co`;
  if (!(await keyAccepted(api, key))) throw new Error("the project does not accept this key (or does not answer): nothing is proven");

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000, query_timeout: 30_000 });
  client.on("error", () => {});
  let stage: string | null = null;
  let databaseUp = false;
  try {
    await client.connect();
    await client.query("SET default_transaction_read_only = on");
    stage = stageOf(await readState(async (sql) => (await client.query(sql)).rows));
    databaseUp = true;
  } catch (error) {
    console.log(`database: ${scrub((error as Error).message, url)}`);
  } finally {
    await client.end().catch(() => {});
  }
  const seen = await outside(api, key);
  let bad = 0;
  const line = (label: string, verdict: Verdict, detail: string) => {
    if (verdict !== "PASS") bad++;
    console.log(`${verdict.padEnd(10)}  ${label}  (${detail})`);
  };
  line("database: private ping only, listening rule, only the server can send", !databaseUp ? "NOT PROVEN" : stage === "m2" ? "PASS" : "FAIL", `state: ${stage ?? "unexpected"}`);
  line("public channel refused", publicVerdict(seen.publicJoin), `${seen.publicJoin.status}; ${seen.publicJoin.delivered} message(s) got through`);
  line("stranger refused on a private channel", privateVerdict(seen.privateJoin), seen.privateJoin.status);
  line("Data API closed", apiVerdict(seen.api.http, seen.api.code, databaseUp), `HTTP ${seen.api.http}, code ${seen.api.code}`);
  console.log(bad ? `\n${bad} check(s) did not pass.` : "\nALL PASSED.");
  return bad ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(`STOPPED: ${error.message}`);
    process.exit(2);
  },
);
