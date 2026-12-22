// The production scripts, offline: the project guard, the hidden prompt, one-step migrations (refusals and
// half-way failures, with a fake database) and the verdicts. Touches nothing.
//   npx tsx scripts/test-prod-scripts.ts
import { PassThrough } from "node:stream";
import { MIGRATIONS, projectRef, prompter, requireProject, runStep, scrub, stageOf, undoSql, type DbState, type RunDeps, type Step } from "./prod/core";
import { apiVerdict, privateVerdict, publicVerdict } from "./prod/outside";

let checks = 0;
let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
};
const throws = (run: () => unknown) => {
  try {
    run();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
};

const PASSWORD = "pa55word";
const url = (ref: string, port = 5432) => `postgresql://postgres.${ref}:${PASSWORD}@aws-0-x.pooler.supabase.com:${port}/postgres`;
const PROD = "cpqdabcdefghijklmnop";
const DEV = "lanrabcdefghijklmnop";

const state = (stage: "before" | "m1" | "m2"): DbState => ({ sends: stage === "m1" ? 2 : 1, publicSend: stage !== "m2", rule: stage === "before" ? null : "SELECT anon", insertRules: 0, anonCanRun: false, authCanRun: false, triggerOn: true });

// A database that moves to `after` when the step's SQL runs, with BEGIN / ROLLBACK.
function fake(start: "before" | "m1" | "m2", after: "before" | "m1" | "m2", opts: { applied?: string[]; failed?: string[]; local?: string[]; word?: boolean; sqlFails?: boolean; wrongResult?: boolean; commitFails?: boolean; recordFails?: boolean } = {}) {
  const world = { stage: start as string, saved: start as string, ran: [] as string[], said: [] as string[], recorded: 0 };
  const deps: RunDeps = {
    query: async (sql) => {
      if (sql === "SELECT 1" || sql === "select 1") return [];
      if (sql.includes("from pg_proc")) return [opts.wrongResult && world.ran.includes("STEP") ? { ...state("before"), sends: 9 } : state(world.stage as "m1")] as never;
      if (sql === "BEGIN" || sql.startsWith("SET LOCAL")) return [];
      if (sql === "ROLLBACK") world.stage = world.saved;
      else if (sql === "COMMIT") {
        if (opts.commitFails) throw new Error("connection lost");
        world.saved = world.stage;
      } else {
        world.ran.push("STEP");
        if (opts.sqlFails) throw new Error("permission denied");
        world.stage = after;
      }
      return [];
    },
    history: async () => ({ applied: opts.applied ?? [], failed: opts.failed ?? [] }),
    local: () => opts.local ?? [],
    sqlFile: () => "-- sql",
    undo: () => "-- undo",
    record: async () => {
      if (opts.recordFails) throw new Error("no connection");
      world.recorded++;
    },
    confirm: async () => opts.word ?? true,
    say: (line) => world.said.push(line),
  };
  return { deps, world, text: () => world.said.join("\n") };
}
const M1 = MIGRATIONS["1"].name;
const M2 = MIGRATIONS["2"].name;

async function main() {
  console.log("== the project guard");
  check("production accepted", projectRef(url(PROD)) === PROD && !throws(() => requireProject(PROD, false)));
  check("dev refused without the rehearsal flag", throws(() => requireProject(DEV, false)).includes("Nothing was done"));
  check("production refused in a rehearsal", throws(() => requireProject(PROD, true)).includes("Nothing was done"));
  check("transaction pooler, other hosts and junk refused", [url(PROD, 6543), `postgresql://postgres:${PASSWORD}@db.x.supabase.co:5432/postgres`, "hello", ""].every((u) => throws(() => projectRef(u)) !== ""));
  check("errors lose the password and the host", !/pa55word|pooler\.supabase/.test(scrub(`failed for ${url(PROD)} at aws-0-x.pooler.supabase.com pa55word 10.1.2.3`, url(PROD))));

  console.log("== the hidden prompt (a terminal)");
  const input = Object.assign(new PassThrough(), { isTTY: true, raw: [] as boolean[], setRawMode(on: boolean) { this.raw.push(on); } });
  let shown = "";
  const ask = prompter(input, (t) => { shown += t; });
  const secret = ask.secret("Paste: ");
  input.write("secret-valuX\u007f");
  input.write("e\r");
  check("the value is read, backspace included", (await secret) === "secret-value");
  check("nothing typed or pasted is shown; raw mode on then off", shown === "Paste: \n" && input.raw.join() === "true,false", JSON.stringify(shown));
  const piped = new PassThrough();
  const fromPipe = prompter(piped as never, () => {});
  piped.end("first\r\nAPPLY\n");
  check("piped input gives one line per question", (await fromPipe.secret("")) === "first" && (await fromPipe.visible("")) === "APPLY");

  console.log("== one migration, exactly");
  check("states recognised", stageOf(state("before")) === "before" && stageOf(state("m1")) === "m1" && stageOf(state("m2")) === "m2");
  check("anyone able to send or run it = not a known state", stageOf({ ...state("m1"), anonCanRun: true }) === null && stageOf({ ...state("m1"), insertRules: 1 }) === null && stageOf({ ...state("m1"), triggerOn: false }) === null);
  const go = async (f: ReturnType<typeof fake>, step: Step, undo = false) => runStep(f.deps, step, undo);

  let f = fake("before", "m1", { local: [M1] });
  check("apply 1: applied, saved, recorded", (await go(f, "1")) === 0 && f.world.saved === "m1" && f.world.recorded === 1 && f.text().includes(M1));
  f = fake("m1", "m2", { applied: [M1], local: [M1] });
  check("apply 2: applied, saved, recorded", (await go(f, "2")) === 0 && f.world.saved === "m2" && f.world.recorded === 1);
  f = fake("before", "m1", { local: [M1], word: false });
  check("wrong confirmation word: nothing runs", (await go(f, "1")) === 1 && f.world.ran.length === 0 && f.text().includes("Nothing was changed"));
  f = fake("before", "m1", { local: [M1, "20269999000000_other"] });
  check("another migration waiting: refused", (await go(f, "1")) === 1 && f.world.ran.length === 0);
  f = fake("before", "m1", { failed: ["x"] });
  check("half-applied history: refused", (await go(f, "1")) === 1 && f.world.ran.length === 0);
  f = fake("before", "m2");
  check("step 2 before step 1: refused", (await go(f, "2")) === 1 && f.world.ran.length === 0);
  f = fake("m1", "m1", { applied: [M1] });
  check("already done: says so, runs nothing", (await go(f, "1")) === 0 && f.world.ran.length === 0 && f.text().includes("Already done"));

  console.log("== failures half way");
  f = fake("before", "m1", { local: [M1], sqlFails: true });
  check("the SQL fails: rolled back, says nothing changed", (await go(f, "1")) === 1 && f.world.saved === "before" && f.world.recorded === 0 && f.text().includes("Nothing was changed"));
  f = fake("before", "m1", { local: [M1], wrongResult: true });
  check("the result is wrong: rolled back before saving", (await go(f, "1")) === 1 && f.world.saved === "before" && f.world.recorded === 0);
  f = fake("before", "m1", { local: [M1], commitFails: true });
  check("connection lost while saving: says unknown, run again", (await go(f, "1")) === 1 && f.text().includes("UNKNOWN") && f.world.recorded === 0);
  f = fake("before", "m1", { local: [M1], recordFails: true });
  check("history not written: says the SQL IS applied, run again", (await go(f, "1")) === 1 && f.world.saved === "m1" && f.text().includes("The SQL IS applied"));
  f = fake("m1", "m1", { local: [M1] });
  check("...running again only records it", (await go(f, "1")) === 0 && f.world.ran.length === 0 && f.world.recorded === 1);

  console.log("== going back");
  f = fake("m2", "m1", { applied: [M1, M2] });
  check("undo 2 -> both pings", (await go(f, "2", true)) === 0 && f.world.saved === "m1" && f.world.recorded === 0);
  f = fake("m1", "before", { applied: [M1] });
  check("undo 1 -> public only", (await go(f, "1", true)) === 0 && f.world.saved === "before");
  f = fake("m2", "before", { applied: [M1, M2] });
  check("undo 1 while at step 2: refused (undo 2 first)", (await go(f, "1", true)) === 1 && f.world.ran.length === 0);
  const root = process.cwd();
  const sends = (sql: string) => sql.split("realtime.send(").length - 1;
  check("undo SQL comes from the earlier migrations", sends(undoSql(root, "2")) === 2 && sends(undoSql(root, "1")) === 1 && undoSql(root, "1").includes("DROP POLICY"));

  console.log("== verdicts: only a clear no passes");
  const j = (status: string, delivered = 0) => ({ status, delivered });
  check("public: PrivateOnly passes", publicVerdict(j("CHANNEL_ERROR (PrivateOnly: x)")) === "PASS");
  check("public: timeout, other errors are NOT PROVEN", ["TIMED_OUT", "CHANNEL_ERROR (socket closed)", "CHANNEL_ERROR", "CLOSED"].every((s) => publicVerdict(j(s)) === "NOT PROVEN"));
  check("public: joined or delivered fails", publicVerdict(j("SUBSCRIBED")) === "FAIL" && publicVerdict(j("CHANNEL_ERROR (PrivateOnly)", 1)) === "FAIL");
  check("private: Unauthorized passes, timeout does not", privateVerdict(j("CHANNEL_ERROR (Unauthorized: x)")) === "PASS" && privateVerdict(j("TIMED_OUT")) === "NOT PROVEN" && privateVerdict(j("SUBSCRIBED")) === "FAIL");
  check("Data API: only PGRST002 with the database up passes", apiVerdict(503, "PGRST002", true) === "PASS" && apiVerdict(503, "PGRST002", false) === "NOT PROVEN" && apiVerdict(0, "no answer", true) === "NOT PROVEN" && apiVerdict(401, "-", true) === "NOT PROVEN" && apiVerdict(200, "-", true) === "FAIL" && apiVerdict(401, "42501", true) === "FAIL");

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}
void main();
