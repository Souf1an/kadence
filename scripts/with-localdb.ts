// Runs a command against the LOCAL PostgreSQL instead of the dev Supabase project. Never touches .env.
//
//   npx tsx scripts/with-localdb.ts [--target test|rehearsal] -- <command ...>
//   npx tsx scripts/with-localdb.ts --check            (validate and print the banner; run nothing)
//
// Example: npx tsx scripts/with-localdb.ts -- npx tsx scripts/test-tables.ts
//
// The local values live in .env.localdb (kadence_test) or .env.localdb.rehearsal (kadence_rehearsal), written
// by scripts/localdb/setup.ps1 and gitignored. Before running anything this refuses (exit 2) unless:
//   - both URLs are postgres(ql) URLs with a local host (localhost, 127.0.0.1, ::1);
//   - both name the SAME database, and it is the target's (kadence_test or kadence_rehearsal);
//   - the local file defines every name that .env defines (with-server.ts and Next fill missing names from
//     .env, which would let dev Supabase values leak in), and NODE_ENV is not production.
// The command then runs with every name of .env and of the local file removed from the inherited
// environment (a shell override or PRISMA_ALLOW_URL_MISMATCH cannot slip through), the local values set,
// DOTENV_CONFIG_PATH pointing at the local file (so `dotenv/config` loads it instead of .env) and the
// PostgreSQL 17 bin folder first on PATH (an 18 is installed; override with LOCALDB_PG_BIN).
// Values are never printed. Server suites need `npm run build` under this wrapper too (NEXT_PUBLIC_ values
// are inlined at build time); rebuild before any later run against Supabase.
import { spawn, type SpawnOptions } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { parse } from "dotenv";

const TARGETS = {
  test: { file: ".env.localdb", db: "kadence_test" },
  rehearsal: { file: ".env.localdb.rehearsal", db: "kadence_rehearsal" },
} as const;
type Target = keyof typeof TARGETS;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const PG_BIN = process.env.LOCALDB_PG_BIN ?? "C:\\Program Files\\PostgreSQL\\17\\bin";

function stop(message: string): never {
  console.error(`STOP  with-localdb: ${message}`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const own = sep === -1 ? argv : argv.slice(0, sep);
const command = sep === -1 ? [] : argv.slice(sep + 1);
let target: Target = "test";
let checkOnly = false;
for (let i = 0; i < own.length; i++) {
  const a = own[i];
  if (a === "--check") checkOnly = true;
  else if (a === "--target") {
    const v = own[++i];
    if (v !== "test" && v !== "rehearsal") stop("--target must be test or rehearsal");
    target = v;
  } else stop(`unknown option ${a}`);
}
if (!checkOnly && command.length === 0) stop("usage: with-localdb.ts [--target test|rehearsal] -- <command ...>  (or --check)");

const root = process.cwd();
if (!existsSync(resolve(root, "package.json")) || !existsSync(resolve(root, "prisma", "schema.prisma"))) stop("run it from the repository root");
if (process.env.NODE_ENV === "production" || process.env.VERCEL) stop("NODE_ENV=production or VERCEL is set in this shell");

const { file, db } = TARGETS[target];
const localPath = resolve(root, file);
if (!existsSync(localPath)) stop(`${file} not found; run scripts\\localdb\\setup.ps1 first`);
const local = parse(readFileSync(localPath));
if (local.NODE_ENV === "production") stop(`${file} sets NODE_ENV=production`);

function inspect(name: "DATABASE_URL" | "DIRECT_URL") {
  const raw = local[name];
  if (!raw) return stop(`${name} is missing in ${file}`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return stop(`${name} in ${file} is not a valid URL`);
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") stop(`${name} is not a postgres URL`);
  if (!LOCAL_HOSTS.has(u.hostname)) stop(`${name} host is not local (only localhost, 127.0.0.1, ::1 are accepted)`);
  const database = decodeURIComponent(u.pathname.slice(1));
  if (database !== db) stop(`${name} names database "${database}", but target ${target} needs "${db}"`);
  return { host: u.hostname, port: u.port || "5432", database };
}
const a = inspect("DATABASE_URL");
const b = inspect("DIRECT_URL");
if (a.host !== b.host || a.port !== b.port || a.database !== b.database) stop("DATABASE_URL and DIRECT_URL do not point at the same local database");

const envPath = resolve(root, ".env");
const devNames = existsSync(envPath) ? Object.keys(parse(readFileSync(envPath))) : [];
const missing = devNames.filter((k) => !(k in local));
if (missing.length > 0) stop(`${file} lacks ${missing.length} name(s) that .env defines: ${missing.join(", ")}`);

console.log(`LOCAL DATABASE ${a.database} (${a.host}:${a.port}) via ${file}; .env and the Supabase dev project are NOT used`);
if (checkOnly) {
  console.log("check OK: nothing was run");
  process.exit(0);
}

// Child environment: inherited, minus every name either file defines (case-insensitive: Windows), plus local.
const drop = new Set([...devNames, ...Object.keys(local), "DOTENV_CONFIG_PATH", "PRISMA_ALLOW_URL_MISMATCH", "LOCAL_DB"].map((k) => k.toUpperCase()));
const env = {} as NodeJS.ProcessEnv;
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !drop.has(k.toUpperCase())) env[k] = v;
Object.assign(env, local, { DOTENV_CONFIG_PATH: localPath, LOCAL_DB: target });
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
if (existsSync(PG_BIN)) env[pathKey] = `${PG_BIN}${delimiter}${env[pathKey] ?? ""}`;
else console.error(`warning: ${PG_BIN} not found; psql and pg_dump on PATH may be another version`);

// One command line (shell) so npx.cmd works on Windows; quote what needs it. Arguments come from the caller.
const quote = (s: string) => (/^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);
const options: SpawnOptions = { shell: true, stdio: "inherit", env };
const child = spawn(command.map(quote).join(" "), options);
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on("error", (e) => stop(`could not start the command: ${e.message}`));
