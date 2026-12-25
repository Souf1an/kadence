// Tests lib/tx-options.ts: explicit options on EVERY interactive transaction, and the P2028 log field.
//   npx tsx --env-file=.env scripts/test-tx-options.ts
// 1) Inspect: a TypeScript AST scan of lib/ and app/ finds every prisma.$transaction(async (tx) => ...)
//    and requires an explicit options argument: STAFF_TX_OPTIONS for the owner/staff actions that used
//    Prisma's defaults, the modules' own TX constants (values unchanged) elsewhere.
// 1c) Every write reachable from a server action (scripts/demo-write-scan.ts) is gated or allow-listed.
// 2) Spy: addTables (lib/tables-core.ts) is called with prisma.$transaction replaced by a spy; the spy
//    records the options and throws, so nothing reaches the database.
// 3) transactionLimitDetail: real P2028 errors (a transaction past its timeout, a pool with no free
//    connection; read-only SELECTs) and synthetic ones with a code frame holding "user text".
// 4) Every log site that can see an interactive transaction's error adds the field; runAsOwner logs
//    the limit line for P2028 and never the code frame.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../app/generated/prisma/client";
import { prisma } from "../lib/prisma";
import { STAFF_TX_OPTIONS, transactionLimitDetail } from "../lib/tx-options";
import { addTables } from "../lib/tables-core";
import { runAsOwner } from "../lib/inventory-run";
import { scanDemoWrites, type WriteKind } from "./demo-write-scan";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const ROOT = process.cwd();
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return /generated|node_modules/.test(p) ? [] : files(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

type Site = { file: string; line: number; fn: string; interactive: boolean; options: string | null };
function transactionSites(): Site[] {
  const out: Site[] = [];
  for (const f of [...files(join(ROOT, "lib")), ...files(join(ROOT, "app"))]) {
    const src = ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "$transaction") {
        const a0 = n.arguments[0];
        let p: ts.Node | undefined = n.parent;
        let fn = "?";
        while (p) {
          if (ts.isFunctionDeclaration(p) && p.name) { fn = p.name.text; break; }
          p = p.parent;
        }
        out.push({
          file: relative(ROOT, f).split("\\").join("/"),
          line: src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1,
          fn,
          interactive: !!a0 && (ts.isArrowFunction(a0) || ts.isFunctionExpression(a0)),
          options: n.arguments[1] ? n.arguments[1].getText(src).replace(/\s+/g, " ") : null,
        });
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return out;
}

async function main() {
  console.log("== 1. Every interactive transaction has explicit options");
  check("STAFF_TX_OPTIONS is exactly { maxWait: 10000, timeout: 10000 }",
    JSON.stringify(STAFF_TX_OPTIONS) === JSON.stringify({ maxWait: 10_000, timeout: 10_000 }));
  const sites = transactionSites();
  const interactive = sites.filter((s) => s.interactive);
  check(`interactive transactions found: ${interactive.length} (22 at the time of writing)`, interactive.length >= 22, String(interactive.length));
  for (const s of interactive) check(`${s.file}:${s.line} ${s.fn}: explicit options (${s.options ?? "NONE"})`, s.options !== null);
  const mustUseStaff = [["lib/menu-categories.ts", "saveCategory"], ["lib/menu-items.ts", "saveDish"], ["lib/dish-photo-core.ts", "deleteDishWithPhoto"], ["lib/dish-photo-core.ts", "setDishPhotoAs"], ["lib/dish-photo-core.ts", "removeDishPhotoAs"], ["lib/place-order.ts", "placeOrder"], ["lib/tables-core.ts", "addTables"], ["lib/menu-reorder.ts", "moveCategoryIn"], ["lib/menu-reorder.ts", "moveItemIn"]];
  for (const [file, fn] of mustUseStaff) {
    const s = interactive.find((x) => x.file === file && x.fn === fn);
    check(`${file} ${fn}: uses STAFF_TX_OPTIONS`, s?.options === "STAFF_TX_OPTIONS", s?.options ?? "not found");
  }
  // Everything else keeps its module's own TX constant, with its value UNCHANGED.
  const expectedTx: Record<string, string> = {
    "lib/advance-order-core.ts": "{ maxWait: 10_000, timeout: 10_000 }",
    "lib/inventory-core.ts": "{ maxWait: 10_000, timeout: 10_000 }",
    "lib/menu-options-core.ts": "{ maxWait: 10_000, timeout: 10_000 }",
    "lib/recipes-core.ts": "{ maxWait: 10_000, timeout: 10_000 }",
    "lib/demo-seed.ts": "{ maxWait: 15_000, timeout: 120_000 }",
    // Demo freshness (902f0ec): the same values as STAFF_TX_OPTIONS; its gate (3 s lock, 3.5 s statement) fits inside.
    "lib/demo-freshen.ts": "{ maxWait: 10_000, timeout: 10_000 }",
  };
  for (const s of interactive.filter((x) => x.options === "TX")) {
    const decl = /const TX = (\{[^}]*\}) as const;/.exec(readFileSync(join(ROOT, s.file), "utf8"))?.[1];
    check(`${s.file}:${s.line} ${s.fn}: its own TX = ${decl} (unchanged)`, decl === expectedTx[s.file], `${decl} vs ${expectedTx[s.file]}`);
  }
  // Array-form batches: Prisma 7.10.1 applies maxWait/timeout to them too (client.js: _transactionWithArray
  // passes {kind:"batch", maxWait, timeout}; requestBatch starts a transaction with them).
  const batches = sites.filter((s) => !s.interactive);
  check(`array-form batches found: ${batches.length} (1 at the time of writing: createInvitation; the reorders are interactive since step 18)`, batches.length >= 1, String(batches.length));
  for (const s of batches) check(`${s.file}:${s.line} ${s.fn} (batch): uses STAFF_TX_OPTIONS`, s.options === "STAFF_TX_OPTIONS", s.options ?? "NONE");
  // ONE exemption from the two rules below, by file AND function: the week-1 production check. Read-only
  // transaction (Postgres refuses writes and FOR UPDATE there, scripts/test-prod-week1.ts), run by hand, and
  // it needs longer than STAFF_TX_OPTIONS. Its options are pinned here.
  const isWeek1 = (s: Site) => s.file === "lib/prod-week1.ts" && s.fn === "inReadOnlyTransaction";
  const week1 = interactive.filter(isWeek1);
  check("exempt from the two rules below: lib/prod-week1.ts inReadOnlyTransaction, once, with its pinned options",
    week1.length === 1 && week1[0].options === "{ maxWait: 10_000, timeout: 90_000 }", week1.map((s) => s.options).join(","));
  const otherOptions = interactive.filter((s) => !isWeek1(s) && s.options !== "STAFF_TX_OPTIONS" && s.options !== "TX");
  check("no interactive transaction uses any other options expression",
    otherOptions.length === 0, otherOptions.map((s) => `${s.file}:${s.line} ${s.options}`).join(", "));
  const unbounded = interactive.filter((s) => {
    const src = readFileSync(join(ROOT, s.file), "utf8").split("\n").slice(s.line - 1, s.line + 2).join("\n");
    return !isWeek1(s) && !/boundIdleInTransaction\(tx/.test(src);
  });
  check("every interactive transaction still bounds idle time first (boundIdleInTransaction)",
    unbounded.length === 0, unbounded.map((s) => `${s.file}:${s.line} ${s.fn}`).join(", "));
  // The restaurant gate (lib/restaurant-lock.ts): the FIRST row lock of every interactive transaction,
  // i.e. the first query after boundIdleInTransaction. Only the demo reset is exempt: it takes the
  // Restaurant row FOR UPDATE itself, right after its advisory lock.
  console.log("\n== 1b. The restaurant gate comes first");
  // More exemptions: the demo is refused BEFORE these transactions open, so the gate (which only acts in
  // a demo) would do nothing. Each one holds only while that refusal is still in front of the transaction.
  const REFUSED_BEFORE: Record<string, { why: string; refusal: RegExp }> = {
    "lib/accept-invite.ts joinInvite": { why: "invitationRefusal redirects demo restaurants and demo accounts first", refusal: /if \(invitationRefusal\([^\n]*restaurantIsDemo[^\n]*\) \{\s*redirect\(/ },
    "lib/member-removal-core.ts removeMember": { why: "a demo restaurant returns DEMO_RESTRICTED first", refusal: /if \(restaurant\.isDemo\) return \{ ok: false, error: "DEMO_RESTRICTED" \};/ },
    "lib/password-reset-core.ts issueLink": { why: "a demo account returns DEMO_RESTRICTED first", refusal: /if \(isDemoEmail\(account\.email\)\) return \{ ok: false, error: "DEMO_RESTRICTED" \};/ },
    "lib/password-reset-core.ts redeemResetLink": { why: "a demo account returns INVALID_LINK first", refusal: /if \(!user \|\| isDemoEmail\(user\.email\)\) return INVALID;/ },
  };
  for (const s of interactive) {
    if (isWeek1(s)) continue; // exempt above: read-only, takes no row lock
    const exempt = REFUSED_BEFORE[`${s.file} ${s.fn}`];
    if (exempt) {
      const src = readFileSync(join(ROOT, s.file), "utf8").split("\n");
      let start = s.line - 1;
      while (start > 0 && !new RegExp(`function ${s.fn}\\b`).test(src[start])) start--;
      check(`${s.file}:${s.line} ${s.fn}: exempt (${exempt.why})`, exempt.refusal.test(src.slice(start, s.line - 1).join("\n")), "the demo refusal is no longer before the transaction");
      continue;
    }
    const lines = readFileSync(join(ROOT, s.file), "utf8").split("\n").slice(s.line - 1, s.line + 12);
    const idle = lines.findIndex((l) => /boundIdleInTransaction\(tx/.test(l));
    const next = lines.slice(idle + 1).find((l) => /\bawait\b|\btx\./.test(l) && !/^\s*\/\//.test(l)) ?? "";
    if (s.file === "lib/demo-seed.ts") {
      check(`${s.file}:${s.line} ${s.fn}: exempt (the reset locks the Restaurant row FOR UPDATE after its advisory lock)`, /pg_try_advisory_xact_lock/.test(next), next.trim());
      continue;
    }
    check(`${s.file}:${s.line} ${s.fn}: first query after the idle bound is gateRestaurant(tx, ...)`, /await gateRestaurant\(tx, /.test(next), next.trim());
  }

  // 1c. Every write a server action can reach (scripts/demo-write-scan.ts, TypeScript type checker) is
  // GATED, or on this allow-list with its expected kind and a reason. A new ungated write fails here; an
  // allow-listed write that disappears or changes kind fails too (keep the list exact). The UNGATED-SINGLE
  // writes that run in a demo are proven at runtime by family (ix) of scripts/test-reset-concurrency.ts
  // (one write statement, no other lock, completes only after a reset commits, never DEMO_RESETTING).
  console.log("\n== 1c. Every write reachable from a server action is gated or allow-listed");
  const IN_DEMO = "runs in a demo: one statement, no other lock; waits for a running reset to commit (family ix)";
  const JOIN = "no gate: invitationRefusal redirects a demo before this transaction (checked in 1b)";
  const REMOVE = "no gate: removeMember returns DEMO_RESTRICTED for a demo before this transaction (checked in 1b)";
  const ALLOW: Record<string, { kind: WriteKind; why: string }> = {
    "lib/accept-invite.ts joinInvite $queryRaw FOR UPDATE": { kind: "UNGATED-TX", why: JOIN },
    "lib/member-removal-core.ts removeMember $queryRaw FOR UPDATE": { kind: "UNGATED-TX", why: REMOVE },
    "lib/member-removal-core.ts removeMember session.deleteMany": { kind: "UNGATED-TX", why: REMOVE },
    "lib/password-reset-links.ts cancelResetLinks verification.deleteMany": { kind: "UNGATED-HELPER", why: "inside removeMember's transaction, after its demo refusal; reset links are never made for a demo" },
    "lib/member-removal-core.ts removeMember membership.delete": { kind: "UNGATED-TX", why: REMOVE },
    "lib/member-removal-core.ts removeMember invitation.deleteMany": { kind: "UNGATED-TX", why: REMOVE },
    "lib/member-removal-core.ts removeMember account.deleteMany": { kind: "UNGATED-TX", why: REMOVE },
    "lib/member-removal-core.ts removeMember verification.deleteMany": { kind: "UNGATED-TX", why: REMOVE },
    "lib/member-removal-core.ts removeMember user.update": { kind: "UNGATED-TX", why: REMOVE },
    "lib/recipes-core.ts setAutoHideOutOfStock restaurant.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/inventory-core.ts updateIngredient ingredient.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/menu-items.ts setAvailability menuItem.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/menu-categories.ts deleteCategory category.deleteMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/menu-options-core.ts setChoiceAvailability optionChoice.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/recipes-core.ts updateDishRecipeLine recipeLine.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/recipes-core.ts removeDishRecipeLine recipeLine.deleteMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/recipes-core.ts updateChoiceRecipeLine choiceRecipeLine.updateMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/recipes-core.ts removeChoiceRecipeLine choiceRecipeLine.deleteMany": { kind: "UNGATED-SINGLE", why: IN_DEMO },
    "lib/advance-order-core.ts advanceOrderAs order.updateMany": { kind: "UNGATED-SINGLE", why: `the non-start moves (PREPARING onwards) ${IN_DEMO}; the start (PENDING) is gated` },
    "lib/tables-core.ts deleteTable diningTable.deleteMany": { kind: "UNGATED-SINGLE", why: "refused with DEMO_RESTRICTED in a demo before the write (isDemoRestaurant)" },
    "lib/tables-core.ts regenerateCode diningTable.updateMany": { kind: "UNGATED-SINGLE", why: "refused with DEMO_RESTRICTED in a demo before the write (isDemoRestaurant)" },
    "lib/accept-invite.ts acceptInvite invitation.updateMany": { kind: "UNGATED-SINGLE", why: "refused with DEMO_RESTRICTED for a demo restaurant before any write (invitationRefusal)" },
    "lib/accept-invite.ts acceptInvite membership.upsert": { kind: "UNGATED-SINGLE", why: "refused with DEMO_RESTRICTED for a demo restaurant before any write (invitationRefusal)" },
    "lib/accept-invite.ts joinInvite invitation.updateMany": { kind: "UNGATED-SINGLE", why: "refused with DEMO_RESTRICTED for a demo restaurant before any write (invitationRefusal)" },
    "lib/accept-invite.ts joinInvite membership.upsert": { kind: "UNGATED-TX", why: JOIN },
    "lib/invitations-core.ts createInvitation invitation.create": { kind: "UNGATED-TX", why: "array transaction; refused with DEMO_RESTRICTED in a demo before it (restaurant.isDemo)" },
    "lib/invitations-core.ts createInvitation invitation.deleteMany": { kind: "UNGATED-TX", why: "array transaction; refused with DEMO_RESTRICTED in a demo before it (restaurant.isDemo)" },
    "lib/invitations.ts revokeInvite invitation.deleteMany": { kind: "UNGATED-SINGLE", why: "a demo restaurant has no invitations (creation refused): the delete matches no row and waits on nothing" },
    "lib/place-order.ts placeOrder order.create": { kind: "UNGATED-HELPER", why: "placeWith(prisma) only when !restaurant.isDemo; a demo runs placeWith(tx) behind the gate" },
    "lib/throttle.ts takeToken $queryRaw INSERT INTO \"ThrottleBucket\"": { kind: "UNGATED-SINGLE", why: "the demo write throttle (lib/demo-write-gate.ts): one autocommit upsert on its own ThrottleBucket row, never a restaurant row; the reset never locks ThrottleBucket" },
  };
  const scan = scanDemoWrites(ROOT);
  check(`scan: ${scan.entries.length} server actions, ${scan.reached} reachable functions, ${scan.sites.length} writes (72 at the time of writing)`, scan.entries.length >= 40 && scan.sites.length >= 72, `${scan.entries.length} / ${scan.sites.length}`);
  const counts = new Map<string, number>();
  for (const s of scan.sites) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  console.log(`      by kind: ${[...counts].map(([k, v]) => `${k} ${v}`).join(", ")}`);
  const allowSeen = new Set<string>();
  for (const s of scan.sites) {
    if (s.kind === "GATED" || s.kind === "GATE") continue;
    const a = ALLOW[s.key];
    allowSeen.add(s.key);
    check(`${s.file}:${s.line} ${s.fn} ${s.what}: ${s.kind}${a ? ` (allow-listed: ${a.why})` : ""}`, !!a && a.kind === s.kind, a ? `allow-list expects ${a.kind}` : `NOT gated and NOT allow-listed (${s.why})`);
  }
  for (const k of Object.keys(ALLOW)) if (!allowSeen.has(k)) check(`allow-list entry still matches an ungated write: ${k}`, false, "stale entry: remove it or fix the scan");

  console.log("\n== 2. Spy: addTables passes STAFF_TX_OPTIONS to prisma.$transaction");
  const real = prisma.$transaction;
  const seen: unknown[] = [];
  const SENTINEL = new Error("spy: stop before the database");
  (prisma as unknown as { $transaction: unknown }).$transaction = (_fn: unknown, options: unknown) => { seen.push(options); return Promise.reject(SENTINEL); };
  let thrown: unknown = null;
  try { await addTables("spy-restaurant-id", 1); } catch (e) { thrown = e; } finally {
    (prisma as unknown as { $transaction: unknown }).$transaction = real;
  }
  check("addTables called prisma.$transaction exactly once, with STAFF_TX_OPTIONS (the same object)", seen.length === 1 && seen[0] === STAFF_TX_OPTIONS, JSON.stringify(seen));
  check("...and the spy's error propagated (nothing reached the database)", thrown === SENTINEL);

  console.log("\n== 3. transactionLimitDetail");
  const p2028 = (message: string) => Object.assign(new Error(message), { name: "PrismaClientKnownRequestError", code: "P2028" });
  const frame = "\nInvalid `tx.category.update()` invocation in\nC:\\app\\lib\\x.ts:1:1\n\n→ 12 data: { name: \"SECRET user text\" }\nTransaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5012 ms passed since the start of the transaction. Consider increasing the interactive transaction timeout or doing less work in the transaction.";
  const d1 = transactionLimitDetail(p2028(frame)).detail ?? "";
  check("timeout shape: the 'Transaction API error:' line only, with the numbers", d1.startsWith("Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5012 ms passed"), d1);
  check("...never the code frame (no 'SECRET', no 'Invalid', no path)", !/SECRET|Invalid|\\app\\/.test(d1));
  check("...at most 300 characters", d1.length <= 300, String(d1.length));
  check("maxWait shape (one line)", transactionLimitDetail(p2028("Transaction API error: Unable to start a transaction in the given time.")).detail === "Transaction API error: Unable to start a transaction in the given time.");
  check("P2028 without such a line -> nothing", JSON.stringify(transactionLimitDetail(p2028("\nInvalid `x` invocation:\n\nSECRET"))) === "{}");
  check("another Prisma code (P2002) -> nothing, even with a 'Transaction API error:' line", JSON.stringify(transactionLimitDetail(Object.assign(new Error("Transaction API error: SECRET"), { code: "P2002" }))) === "{}");
  check("plain Error, null, undefined, a string -> nothing", [new Error("x"), null, undefined, "P2028"].every((v) => JSON.stringify(transactionLimitDetail(v)) === "{}"));

  // Real P2028 errors from Prisma 7.10.1 (read-only SELECTs, a private 1-connection pool).
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: PG_SESSION_OPTIONS, max: 1 });
  const p = new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true }) });
  try {
    // Open the pool's connection first (a new connection to the pooler can take seconds from here), and
    // give this case a long maxWait: only the 300 ms TIMEOUT may fire.
    await p.$queryRaw`SELECT 1`;
    let e1: unknown = null;
    try { await p.$transaction(async (tx) => { await new Promise((r) => setTimeout(r, 700)); await tx.$queryRaw`SELECT 1`; }, { maxWait: 10_000, timeout: 300 }); } catch (e) { e1 = e; }
    const r1 = transactionLimitDetail(e1).detail ?? "";
    check(`real timeout P2028 -> "${r1.slice(0, 90)}..."`, (e1 as { code?: string })?.code === "P2028" && /The timeout for this transaction was 300 ms, however \d+ ms passed/.test(r1), r1);
    // Hold the pool's only connection in a transaction that has really STARTED (a slow moment must not
    // make the holder itself miss its own maxWait), then ask for a second one with a 200 ms maxWait.
    let release: () => void = () => {};
    let started!: () => void;
    const isStarted = new Promise<void>((r) => { started = r; });
    const held = p.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      started();
      await new Promise<void>((r) => { release = r; });
    }, { maxWait: 10_000, timeout: 30_000 }).catch((e: unknown) => e);
    const first = await Promise.race([isStarted.then(() => "started"), held.then(() => "holder failed")]);
    let e2: unknown = null;
    if (first === "started") {
      try { await p.$transaction(async (tx) => tx.$queryRaw`SELECT 1`, { maxWait: 200, timeout: 5000 }); } catch (e) { e2 = e; }
    }
    release();
    const heldResult = await held;
    const r2 = transactionLimitDetail(e2).detail ?? "";
    check(`real maxWait P2028 -> "${r2}"`, first === "started" && (e2 as { code?: string })?.code === "P2028" && r2 === "Transaction API error: Unable to start a transaction in the given time.",
      `${first}; holder: ${(heldResult as { code?: string } | undefined)?.code ?? "ok"}; got ${r2}`);
  } catch (error) {
    check(`real P2028 errors: unexpected ${(error as Error).name}`, false, String((error as Error).message).split("\n").find((l) => l.startsWith("Transaction")) ?? "");
  } finally {
    await p.$disconnect();
  }

  console.log("\n== 4. Log sites");
  const sitesWithTx = ["lib/menu-categories.ts", "lib/menu-items.ts", "lib/tables.ts", "lib/inventory-run.ts", "lib/advance-order-core.ts", "lib/advance-order.ts", "app/api/demo-reset/route.ts", "lib/dish-photo-core.ts"];
  for (const f of sitesWithTx) {
    const src = readFileSync(join(ROOT, f), "utf8");
    const calls = [...src.matchAll(/console\.error\(([^;]*)\);/g)].map((m) => m[1]);
    check(`${f}: its console.error adds ...transactionLimitDetail(e) to { name, code }`, calls.length >= 1 && calls.every((c) => /\{ name: e\?\.name, code: e\?\.code, \.\.\.transactionLimitDetail\(e\) \}$/.test(c)), calls.join(" | "));
  }
  // runAsOwner (stock, options, recipes actions): what is actually logged.
  const lines: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); };
  try {
    await runAsOwner({ restaurant: { id: "r" }, user: { id: "u" } } as never, async () => { throw p2028(frame); }, () => {}, "probe action");
    await runAsOwner({ restaurant: { id: "r" }, user: { id: "u" } } as never, async () => { throw Object.assign(new Error("SECRET P2002 message"), { name: "PrismaClientKnownRequestError", code: "P2002" }); }, () => {}, "probe action");
  } finally {
    console.error = realError;
  }
  check("runAsOwner, P2028: logs name, code and the limit line only", lines[0]?.includes('"code":"P2028"') && lines[0].includes("The timeout for this transaction was 5000 ms") && !/SECRET|Invalid/.test(lines[0]), lines[0]);
  check("runAsOwner, P2002: logs name and code only (no detail, no message)", lines[1] === 'probe action failed {"name":"PrismaClientKnownRequestError","code":"P2002"}', lines[1]);

  await prisma.$disconnect();
  console.log(`\n${checks - failures} of ${checks} checks passed (no rows written).`);
  if (failures > 0) process.exit(1);
}

main();
