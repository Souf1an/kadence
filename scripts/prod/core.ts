// Shared by the production scripts in this folder (PROD-RUNBOOK). Nothing here reads .env or prints a URL,
// a host, a password or a key. Offline tests: scripts/test-prod-scripts.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PROD_PREFIX = "cpqd";
export const DEV_PREFIX = "lanr";
/** `--rehearse-on-dev`: the same script against the dev project only (it then refuses production). */
export const REHEARSE_FLAG = "--rehearse-on-dev";

// ---- the connection string -------------------------------------------------------------------

export function projectRef(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("that is not a connection string");
  }
  const [role, ref] = decodeURIComponent(parsed.username).split(".");
  if (!/^postgres(ql)?:$/.test(parsed.protocol) || role !== "postgres" || !/^[a-z0-9]{16,30}$/.test(ref ?? "") || !parsed.hostname.endsWith(".pooler.supabase.com") || parsed.port !== "5432") {
    throw new Error("paste the SESSION pooler string: postgresql://postgres.<ref>:<password>@….pooler.supabase.com:5432/postgres");
  }
  return ref;
}

export function requireProject(ref: string, rehearse: boolean): void {
  const wanted = rehearse ? DEV_PREFIX : PROD_PREFIX;
  if (!ref.startsWith(wanted)) throw new Error(`wrong project (${ref.slice(0, 4)}…): this needs ${wanted}…. Nothing was done.`);
}

/** An error message with the connection string, its host and its password taken out. */
export function scrub(message: string, url: string): string {
  let out = message;
  try {
    const u = new URL(url);
    for (const secret of [url, u.password, decodeURIComponent(u.password), u.hostname]) if (secret) out = out.split(secret).join("…");
  } catch {
    if (url) out = out.split(url).join("…");
  }
  return out.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "…").slice(0, 300);
}

// ---- prompts ---------------------------------------------------------------------------------

type Input = NodeJS.EventEmitter & { isTTY?: boolean; setRawMode?: (on: boolean) => void; resume: () => void; pause: () => void; setEncoding: (e: BufferEncoding) => void };

/** Line prompts on one input. `secret` never echoes; on a terminal the typed or pasted text is not shown. */
export function prompter(input: Input, write: (text: string) => void) {
  let buffer = "";
  let ended = false;
  let wake: (() => void) | null = null;
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    wake?.();
  });
  input.on("end", () => {
    ended = true;
    wake?.();
  });

  const line = async (echo: boolean) => {
    let out = "";
    let lastWasCr = false;
    for (;;) {
      while (buffer) {
        const c = buffer[0];
        buffer = buffer.slice(1);
        if (c === "\n" && lastWasCr) {
          lastWasCr = false;
          continue;
        }
        if (c === "\r" || c === "\n") {
          if (c === "\r" && buffer.startsWith("\n")) buffer = buffer.slice(1);
          if (input.isTTY) write("\n");
          return out.trim();
        }
        lastWasCr = false;
        if (c === "\u0003") throw new Error("cancelled");
        if (c === "\u0008" || c === "\u007f") {
          if (out && echo && input.isTTY) write("\b \b");
          out = out.slice(0, -1);
        } else if (c >= " ") {
          out += c;
          if (echo && input.isTTY) write(c);
        }
      }
      if (ended) {
        if (out) return out.trim();
        throw new Error("no input");
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  };

  const ask = async (question: string, echo: boolean) => {
    write(question);
    if (input.isTTY) input.setRawMode?.(true);
    input.resume();
    try {
      return await line(echo);
    } finally {
      if (input.isTTY) input.setRawMode?.(false);
      input.pause();
    }
  };
  return { secret: (question: string) => ask(question, false), visible: (question: string) => ask(question, true) };
}

export const terminal = () => prompter(process.stdin as unknown as Input, (text) => void process.stdout.write(text));

/** The hidden prompt and the project check every production script starts with. Prints only the ref. */
export async function askConnection(ask: ReturnType<typeof terminal>, rehearse: boolean): Promise<{ url: string; ref: string }> {
  if (rehearse) console.log("REHEARSAL on the dev project");
  const url = await ask.secret(`Paste the ${rehearse ? "DEV" : "PRODUCTION"} DIRECT_URL (not shown), then Enter: `);
  const ref = projectRef(url);
  requireProject(ref, rehearse);
  console.log(`project ${ref}`);
  return { url, ref };
}

// ---- the database ----------------------------------------------------------------------------

export const MIGRATIONS = {
  "1": { name: "20261222100000_private_kitchen_channel", file: "prisma/migrations/20261222100000_private_kitchen_channel/migration.sql" },
  "2": { name: "20261223000000_kitchen_ping_private_only", file: "prisma/pending/kitchen_ping_private_only.sql" },
} as const;
export type Step = keyof typeof MIGRATIONS;
/** before: the live setup (public ping only). m1: both pings + the listening rule. m2: private ping only. */
export type Stage = "before" | "m1" | "m2";

export type DbState = { sends: number; publicSend: boolean; rule: string | null; insertRules: number; anonCanRun: boolean; authCanRun: boolean; triggerOn: boolean };
export type Query = (sql: string) => Promise<Record<string, unknown>[]>;

export async function readState(query: Query): Promise<DbState> {
  const [row] = await query(`
    select (length(p.prosrc) - length(replace(p.prosrc, 'realtime.send', ''))) / length('realtime.send') as sends,
      p.prosrc ~ 'false' as "publicSend",
      (select cmd || ' ' || array_to_string(roles, ',') from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname = 'kadence_kitchen_listen') as rule,
      (select count(*)::int from pg_policies where schemaname = 'realtime' and cmd in ('INSERT', 'ALL')) as "insertRules",
      has_function_privilege('anon', p.oid, 'execute') as "anonCanRun",
      has_function_privilege('authenticated', p.oid, 'execute') as "authCanRun",
      exists (select 1 from pg_trigger t where t.tgfoid = p.oid and t.tgenabled = 'O') as "triggerOn"
    from pg_proc p where p.oid = 'public.notify_orders_changed()'::regprocedure`);
  return { ...(row as unknown as DbState), sends: Number(row.sends), insertRules: Number(row.insertRules) };
}

export function stageOf(s: DbState): Stage | null {
  if (!s.triggerOn || s.anonCanRun || s.authCanRun || s.insertRules > 0) return null;
  if (s.sends === 1 && s.publicSend && s.rule === null) return "before";
  if (s.rule !== "SELECT anon") return null;
  if (s.sends === 2 && s.publicSend) return "m1";
  if (s.sends === 1 && !s.publicSend) return "m2";
  return null;
}

/** The function of an earlier migration, to go back to it. */
function functionIn(root: string, file: string): string {
  const match = /CREATE OR REPLACE FUNCTION public\.notify_orders_changed\(\)[\s\S]*?\$\$;/.exec(readFileSync(join(root, file), "utf8"));
  if (!match) throw new Error(`no function found in ${file}`);
  return match[0];
}

export function undoSql(root: string, step: Step): string {
  return step === "2"
    ? functionIn(root, MIGRATIONS["1"].file)
    : `${functionIn(root, "prisma/migrations/20261125230000_order_ping_skip_flag/migration.sql")}\nDROP POLICY IF EXISTS kadence_kitchen_listen ON realtime.messages;`;
}

// ---- apply or undo exactly one step ----------------------------------------------------------

export type RunDeps = {
  query: Query;
  /** Names recorded as applied in Prisma's history, and any left half-applied. */
  history: () => Promise<{ applied: string[]; failed: string[] }>;
  /** Migration names in prisma/migrations. */
  local: () => string[];
  /** The SQL of this step's migration file. */
  sqlFile: (step: Step) => string;
  undo: (step: Step) => string;
  /** Put the migration in Prisma's history (and, for step 2, in prisma/migrations). */
  record: (step: Step) => Promise<void>;
  confirm: (word: string) => Promise<boolean>;
  say: (line: string) => void;
};

/** 0: done. 1: refused or failed, and the message says exactly what was changed. */
export async function runStep(deps: RunDeps, step: Step, undo: boolean): Promise<0 | 1> {
  const { say } = deps;
  const migration = MIGRATIONS[step];
  const from: Stage = step === "1" ? "before" : "m1";
  const to: Stage = step === "1" ? "m1" : "m2";
  const [start, target] = undo ? [to, from] : [from, to];
  const stop = (why: string) => {
    say(`STOPPED: ${why} Nothing was changed.`);
    return 1 as const;
  };

  const stage = stageOf(await deps.query("select 1").then(() => readState(deps.query)));
  const history = await deps.history();
  if (history.failed.length) return stop(`Prisma's history has a half-applied migration (${history.failed.join(", ")}).`);
  if (!stage) return stop("the database is not in any expected state.");
  const recorded = history.applied.includes(migration.name);
  const others = deps.local().filter((name) => !history.applied.includes(name) && name !== migration.name);
  if (!undo && others.length) return stop(`other migrations are waiting (${others.join(", ")}).`);
  if (!undo && step === "2" && !history.applied.includes(MIGRATIONS["1"].name)) return stop("migration 1 is not recorded yet.");

  const needsSql = stage === start;
  const needsRecord = !undo && !recorded;
  if (!needsSql && stage !== target) return stop(`the database is at "${stage}", this needs "${start}".`);
  if (!needsSql && !needsRecord) {
    say(`Already done: the database is at "${stage}". Nothing to do.`);
    return 0;
  }

  const sql = undo ? deps.undo(step) : deps.sqlFile(step);
  say(undo ? `This UNDOES step ${step} (${migration.name}).` : `This applies ONE migration: ${migration.name}`);
  if (needsSql) say(`----- SQL -----\n${sql}\n----- end -----`);
  else say("Its SQL is already in the database; only Prisma's history is missing.");
  const word = undo ? "UNDO" : "APPLY";
  if (!(await deps.confirm(word))) return stop(`you did not type ${word}.`);

  if (needsSql) {
    try {
      await deps.query("BEGIN");
      await deps.query("SET LOCAL lock_timeout = '10s'");
      await deps.query(sql);
      // Checked BEFORE the commit: a wrong result is rolled back.
      if (stageOf(await readState(deps.query)) !== target) throw new Error("the result is not the expected one");
    } catch (error) {
      await deps.query("ROLLBACK").catch(() => {});
      say(`FAILED: ${(error as Error).message}`);
      say("Nothing was changed (it was all one transaction). Fix the cause and run this again.");
      return 1;
    }
    try {
      await deps.query("COMMIT");
    } catch (error) {
      say(`FAILED while saving: ${(error as Error).message}`);
      say("UNKNOWN whether it was saved. Run this again: it reads the database first and tells you.");
      return 1;
    }
    say("SQL applied and checked.");
  }

  if (needsRecord) {
    try {
      await deps.record(step);
    } catch (error) {
      say(`FAILED to record it in Prisma's history: ${(error as Error).message}`);
      say("The SQL IS applied and the app works with it. Only the history is missing: run this again.");
      return 1;
    }
    say("Recorded in Prisma's history.");
  }
  say(`PASS: the database is at "${target}" (ping: ${target === "before" ? "public only" : target === "m1" ? "public and private" : "private only"}; only the server can send).`);
  return 0;
}
