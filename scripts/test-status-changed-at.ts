// Order.statusChangedAt (slice 3, kitchen board tempo). Three parts; exits non-zero on any failure.
//
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/test-status-changed-at.ts
//
// A. Source scan: every statement in app/, lib/ and scripts/ that writes Order.status (Prisma
//    order.update / updateMany / create / createMany with a status in its data, raw UPDATE "Order" SET
//    "status", INSERT INTO "Order" with a status column) also writes statusChangedAt in that statement.
// B. Database, in a THROWAWAY restaurant (deleted in `finally`, with proof of zero leftover rows):
//    advanceOrderAs writes the status and statusChangedAt together; a placed order starts NULL; the
//    double-tap guard still holds (two simultaneous taps: one moves, one ALREADY_MOVED, one write);
//    a stale tap writes NEITHER column.
// C. lib/tempo.ts: the owner's thresholds (Dec 6) at their edges, the scale, the column order.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { advanceOrderAs } from "../lib/advance-order-core";
import { byStepStart, tempoOf } from "../lib/tempo";
import { purgeTestData } from "./test-cleanup";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

// ---- A. Source scan --------------------------------------------------------------------------
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) return p.includes("generated") || e.name === "node_modules" ? [] : files(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}
/** The text of a call from `start` (an opening parenthesis) to its matching close. */
function callText(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}
/** The `data` part of a Prisma call at `at`: inline object, or the nearest earlier definition of the variable it names. */
function dataText(src: string, call: string, at: number): string | null {
  const inline = /\bdata:\s*\{/.exec(call);
  if (inline) return callText(call.replace(/\{/g, "(").replace(/\}/g, ")"), inline.index + inline[0].length - 1);
  // `data` shorthand, `data: rows`, or `data: rows.slice(...)`; any other expression (Array.from...) is in the call.
  const named = /\bdata(?::\s*([A-Za-z_$][\w$]*)(?![\w$]*\s*\())?\s*[,}.]/.exec(call);
  if (!named) return /\bdata:/.test(call) ? call : null;
  const v = named[1] ?? "data";
  // The nearest definition before the call (a file may reuse the name); a type annotation is allowed.
  const def = [...src.matchAll(new RegExp(`(?:const|let)\\s+${v}\\s*(?::[^=;]*)?=`, "g"))].filter((d) => d.index < at).at(-1);
  if (!def) return call; // not a local variable (Array.from, a call): the data is written in the call itself
  const end = src.indexOf(";\n", def.index);
  // Arrays built by push between the definition and the call: include the pushes too.
  const pushes = [...src.matchAll(new RegExp(`${v}\\.push\\(`, "g"))]
    .filter((p) => p.index > def.index && p.index < at)
    .map((p) => callText(src, p.index + p[0].length - 1));
  return src.slice(def.index, end) + pushes.join("\n");
}
const writesStatus = (data: string) => /(^|[\s{,(])status(\s*[:,}]|\s*$)/m.test(data);
function scanSources() {
  const found: { where: string; ok: boolean }[] = [];
  for (const f of [...files("app"), ...files("lib"), ...files("scripts")]) {
    if (f === "scripts/test-status-changed-at.ts") continue;
    const src = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
    const line = (i: number) => src.slice(0, i).split("\n").length;
    for (const m of src.matchAll(/\b(?:prisma|tx|db)\.order\.(update|updateMany|create|createMany)\(/g)) {
      const call = callText(src, m.index + m[0].length - 1);
      const data = dataText(src, call, m.index);
      if (data === null || !writesStatus(data)) continue; // no status written (default PENDING on create)
      found.push({ where: `${f}:${line(m.index)} order.${m[1]}`, ok: /statusChangedAt/.test(data) });
    }
    for (const m of src.matchAll(/UPDATE "Order" SET[^`]*/g)) {
      if (!/"status"\s*=/.test(m[0])) continue;
      found.push({ where: `${f}:${line(m.index)} UPDATE "Order"`, ok: /"statusChangedAt"\s*=/.test(m[0]) });
    }
    for (const m of src.matchAll(/INSERT INTO "Order"\s*\(([^)]*)\)/g)) {
      if (!/"status"/.test(m[1])) continue;
      found.push({ where: `${f}:${line(m.index)} INSERT INTO "Order"`, ok: /"statusChangedAt"/.test(m[1]) });
    }
  }
  return found;
}

// ---- B. Database -------------------------------------------------------------------------------
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
type Staff = { status: "ok"; role: string; restaurant: { id: string; isDemo: boolean }; user: { id: string } };

async function database() {
  const r = await prisma.restaurant.create({ data: { name: `Tempo Test ${suffix}`, slug: `tempo-test-${suffix}` }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  const cat = await prisma.category.create({ data: { name: `Mains ${suffix}`, restaurantId: r.id } });
  const dish = await prisma.menuItem.create({ data: { name: `Dish ${suffix}`, price: 5000, restaurantId: r.id, categoryId: cat.id }, select: { id: true } });
  const email = `tempo-owner-${suffix}@example.invalid`;
  userEmails.push(email);
  const u = await auth.api.signUpEmail({ body: { name: `Tempo ${suffix}`, email, password: randomBytes(18).toString("base64url") } });
  const owner: Staff = { status: "ok", role: "OWNER", restaurant: { id: r.id, isDemo: false }, user: { id: u.user.id } };
  let table = 0;
  const place = async () => {
    const t = await prisma.diningTable.create({ data: { restaurantId: r.id, number: ++table, code: generateTableCode() }, select: { code: true } });
    const out = await placeOrder({ slug: r.slug, tableCode: t.code, items: [{ id: dish.id, quantity: 1 }] });
    if (!out.ok) throw new Error(`placeOrder: ${out.error}`);
    return out.orderId;
  };
  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true, statusChangedAt: true } });

  console.log("\n-- B. database --");
  const a = await place();
  const placed = await row(a);
  check("a placed order starts PENDING with statusChangedAt NULL", placed.status === "PENDING" && placed.statusChangedAt === null);

  const t0 = Date.now();
  const start = await advanceOrderAs(owner, a, "PENDING");
  const t1 = Date.now();
  const started = await row(a);
  check(
    "start: status PREPARING and statusChangedAt written together (within the call)",
    start.ok && started.status === "PREPARING" && !!started.statusChangedAt && started.statusChangedAt.getTime() >= t0 - 5 && started.statusChangedAt.getTime() <= t1 + 5,
    JSON.stringify({ start, started }),
  );

  const stale = await advanceOrderAs(owner, a, "PENDING");
  const afterStale = await row(a);
  check(
    "stale tap (already PREPARING): ALREADY_MOVED, neither column written",
    !stale.ok && stale.error === "ALREADY_MOVED" && afterStale.status === "PREPARING" && afterStale.statusChangedAt?.getTime() === started.statusChangedAt?.getTime(),
    JSON.stringify({ stale, afterStale }),
  );

  await new Promise((res) => setTimeout(res, 20));
  const ready = await advanceOrderAs(owner, a, "PREPARING");
  const readyRow = await row(a);
  check(
    "ready: status READY and a LATER statusChangedAt",
    ready.ok && readyRow.status === "READY" && (readyRow.statusChangedAt?.getTime() ?? 0) > (started.statusChangedAt?.getTime() ?? 0),
    JSON.stringify(readyRow),
  );

  for (const [from, to] of [["PENDING", "PREPARING"], ["PREPARING", "READY"], ["READY", "SERVED"]] as const) {
    const id = await place();
    if (from !== "PENDING") await advanceOrderAs(owner, id, "PENDING");
    if (from === "READY") await advanceOrderAs(owner, id, "PREPARING");
    const before = await row(id);
    const [x, y] = await Promise.all([advanceOrderAs(owner, id, from), advanceOrderAs(owner, id, from)]);
    const after = await row(id);
    const oks = [x, y].filter((v) => v.ok).length;
    const moved = [x, y].filter((v) => !v.ok && v.error === "ALREADY_MOVED").length;
    check(
      `double tap ${from} -> ${to}: exactly one moves, the other ALREADY_MOVED; status and time written once`,
      oks === 1 && moved === 1 && after.status === to && !!after.statusChangedAt && after.statusChangedAt.getTime() !== before.statusChangedAt?.getTime(),
      JSON.stringify({ x, y, before, after }),
    );
  }
}

// ---- C. Tempo thresholds -----------------------------------------------------------------------
function tempo() {
  console.log("\n-- C. lib/tempo.ts --");
  const M = 60_000;
  const s = (step: Parameters<typeof tempoOf>[0], ms: number) => tempoOf(step, ms).state;
  check("New: on before 3 min, drifting from 3, off strictly after 5", s("PENDING", 3 * M - 1) === "on" && s("PENDING", 3 * M) === "drift" && s("PENDING", 5 * M) === "drift" && s("PENDING", 5 * M + 1) === "off");
  check("Preparing: drifting from 12 (80 % of 15), off strictly after 20", s("PREPARING", 12 * M - 1) === "on" && s("PREPARING", 12 * M) === "drift" && s("PREPARING", 20 * M) === "drift" && s("PREPARING", 20 * M + 1) === "off");
  check("Ready: drifting from 2, off strictly after 4", s("READY", 2 * M - 1) === "on" && s("READY", 2 * M) === "drift" && s("READY", 4 * M) === "drift" && s("READY", 4 * M + 1) === "off");
  const p = tempoOf("PREPARING", 7 * M);
  check("Preparing scale: 10 ticks of 2 min, 3 reached at 7 min, 7 minutes shown", p.beats === 10 && p.filled === 3 && p.minutes === 7 && p.over === 0);
  const late = tempoOf("PENDING", 9 * M + 30_000);
  check("New at 9.5 min: off, scale full, +4 min over", late.state === "off" && late.filled === late.beats && late.over === 4);
  check("a clock behind the server never gives a negative age", tempoOf("READY", -5000).minutes === 0 && tempoOf("READY", -5000).state === "on");
  const d = (iso: string) => new Date(iso);
  const col = [
    { id: "b", createdAt: d("2026-12-06T10:00:00Z"), statusChangedAt: d("2026-12-06T10:20:00Z") },
    { id: "a", createdAt: d("2026-12-06T10:10:00Z"), statusChangedAt: null },
    { id: "c", createdAt: d("2026-12-06T09:00:00Z"), statusChangedAt: d("2026-12-06T10:05:00Z") },
  ].sort(byStepStart);
  check("column order: longest in the step first (step start = statusChangedAt, else createdAt)", col.map((o) => o.id).join("") === "cab");
}

async function main() {
  console.log("-- A. every Order.status write also writes statusChangedAt --");
  const found = scanSources();
  for (const w of found) check(w.where, w.ok);
  // The known writers (Dec 6), 17 statements: the advance action (2), the demo seed/reset insert (1), and
  // the fixtures of test-costs (5), test-options (2), test-order-limits (3), test-recipes (2), test-stats (2).
  // Fewer means the scan broke; more means a new writer appeared (it is checked above either way).
  check(`the scan finds the known writers (>= 17, found ${found.length})`, found.length >= 17);
  tempo();
  try {
    await database();
  } finally {
    const left = await purgeTestData(prisma, { restaurantIds, userEmails });
    check("cleanup: zero leftover rows", Object.values(left).every((n) => n === 0), JSON.stringify(left));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

main().catch(async (e) => {
  console.error("FAIL  unexpected error:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  await prisma.$disconnect();
  process.exit(1);
});
