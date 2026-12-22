// Applies (or undoes) exactly ONE of the two realtime migrations. You run it yourself:
//   npx tsx scripts/prod/apply-migration.ts 1            public and private ping + the listening rule
//   npx tsx scripts/prod/apply-migration.ts 2            private ping only
//   npx tsx scripts/prod/apply-migration.ts 2 --undo     back to the state before
// Hidden prompt for the connection; refuses any project but cpqd…; shows the SQL; asks for APPLY or UNDO.
// The SQL runs in one transaction and is checked before it is saved.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import pg from "pg";
import { askConnection, MIGRATIONS, REHEARSE_FLAG, runStep, scrub, terminal, undoSql, type Step } from "./core";

const ROOT = join(__dirname, "..", "..");
const folder = join(ROOT, "prisma", "migrations");

const fileOf = (step: Step) => {
  const moved = join(folder, MIGRATIONS[step].name, "migration.sql");
  return existsSync(moved) ? moved : join(ROOT, MIGRATIONS[step].file);
};

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const step = args[0] as Step;
  if (step !== "1" && step !== "2") throw new Error("usage: apply-migration.ts 1|2 [--undo]");
  const undo = args.includes("--undo");
  const ask = terminal();
  const { url } = await askConnection(ask, args.includes(REHEARSE_FLAG));
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000, query_timeout: 60_000 });
  client.on("error", () => {});
  const clean = <T>(promise: Promise<T>) => promise.catch((e: Error) => { throw new Error(scrub(e.message, url)); });
  await clean(client.connect());
  try {
    return await runStep(
      {
        query: (sql) => clean(client.query(sql)).then((r) => (Array.isArray(r) ? [] : r.rows)),
        history: async () => {
          const { rows } = await clean(client.query<{ name: string; done: boolean }>(`select migration_name as name, finished_at is not null as done from _prisma_migrations where rolled_back_at is null`));
          return { applied: rows.filter((r) => r.done).map((r) => r.name), failed: rows.filter((r) => !r.done).map((r) => r.name) };
        },
        local: () => readdirSync(folder).filter((name) => statSync(join(folder, name)).isDirectory()),
        sqlFile: (s) => readFileSync(fileOf(s), "utf8").trim(),
        undo: (s) => undoSql(ROOT, s),
        record: async (s) => {
          const target = join(folder, MIGRATIONS[s].name, "migration.sql");
          if (!existsSync(target)) {
            mkdirSync(dirname(target), { recursive: true });
            renameSync(join(ROOT, MIGRATIONS[s].file), target);
            console.log(`moved ${MIGRATIONS[s].file} into prisma/migrations (commit it afterwards: see the runbook)`);
          }
          const prisma = join(ROOT, "node_modules", "prisma", "build", "index.js");
          const r = spawnSync(process.execPath, [prisma, "migrate", "resolve", "--applied", MIGRATIONS[s].name], {
            cwd: ROOT,
            encoding: "utf8",
            timeout: 120_000,
            // Only this connection: the dev .env is switched off and DATABASE_URL is empty.
            env: { ...process.env, DIRECT_URL: url, DATABASE_URL: "", DOTENV_CONFIG_PATH: ".env.does-not-exist" },
          });
          if (r.status !== 0) throw new Error(scrub(`${r.stderr || r.stdout || "prisma did not finish"}`.trim().split("\n").slice(-3).join(" "), url));
        },
        confirm: async (word) => (await ask.visible(`Type ${word} to continue: `)) === word,
        say: (line) => console.log(line),
      },
      step,
      undo,
    );
  } finally {
    await client.end().catch(() => {});
  }
}

main().then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(`STOPPED: ${error.message}`);
    process.exit(1);
  },
);
