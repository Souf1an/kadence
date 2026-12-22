// Authorization matrix (pre-launch review, Nov 27, 2026). Three parts, exits non-zero on any failure:
//
//   A. SOURCE checks (no database). Server actions cannot run outside a request, so the gate itself is
//      checked in the source: every exported function of every "use server" file reaches
//      getOwnerContext( or getStaffContext( (directly or through a local helper), except the
//      documented public entry points (placeOrder: table code; acceptInvite/joinInvite: invite token);
//      no exported action takes a restaurantId, userId or role parameter (they would come from the
//      browser); every staff page applies the gate; the Better Auth allowlist is exactly 3 entries.
//   B. RULES (no database): ownerFrom, statsAccess, canAdvance, canSeeRecipes and runAsOwner for every
//      role and status.
//   C. LIVE cross-tenant matrix (throwaway data): restaurant A's id used on restaurant B's objects in
//      every core (tables, options, recipes, inventory, orders, public ordering), each refused with no
//      change to B (full before/after snapshot); role refusals on A's own order; one positive control
//      per area so the refusals are not vacuous. Cleanup in `finally` with proof of zero leftover rows.
//
//   npx tsx --env-file=.env scripts/test-authz-matrix.ts
//
// Most single-core cross-tenant cases are also in test-options, test-recipes, test-inventory,
// test-tables and test-costs; this script puts them in one matrix next to the source-level gate checks.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { prisma } from "../lib/prisma";
import { reportFailure, startStep } from "./test-report";
import { countLeft, purgeTestData } from "./test-cleanup";
import { ownerFrom } from "../lib/owner";
import { statsAccess } from "../lib/stats-access";
import { CAN_ADVANCE, canAdvance, canSeeRecipes } from "../lib/order-rules";
import { runAsOwner } from "../lib/inventory-run";
import { deleteDishWithPhoto, removeDishPhotoAs, setDishPhotoAs, type PhotoStaff } from "../lib/dish-photo-core";
import { mockBlobStore } from "./blob-mock";
import { advanceOrderAs } from "../lib/advance-order-core";
import { placeOrder } from "../lib/place-order";
import { readOrderStatus } from "../lib/order-status";
import { generateTableCode } from "../lib/table-code";
import { regenerateCode, deleteTable } from "../lib/tables-core";
import { createInvitation } from "../lib/invitations-core";
import {
  addGroup, updateGroup, deleteGroup, moveGroup, addChoice, updateChoice, deleteChoice, moveChoice, setChoiceAvailability,
} from "../lib/menu-options-core";
import {
  addDishRecipeLine, updateDishRecipeLine, removeDishRecipeLine,
  addChoiceRecipeLine, updateChoiceRecipeLine, removeChoiceRecipeLine, setAutoHideOutOfStock,
} from "../lib/recipes-core";
import {
  addIngredient, updateIngredient, archiveIngredient, unarchiveIngredient, restock, recordWaste, stocktake, listInventory,
} from "../lib/inventory-core";

const ROOT = join(__dirname, "..");
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const errOf = (r: { ok: boolean; error?: string } | null) => (r === null ? "null" : r.ok ? "ok" : r.error);

// ---- A. Source checks ---------------------------------------------------------------------------
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "generated" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

// Top-level chunks: a new chunk starts at every line that begins at column 0 with a non-space,
// non-closing character. Good enough for this codebase's formatting (checked by the counts below).
function topLevelFunctions(src: string) {
  const lines = src.split(/\r?\n/);
  const chunks: string[] = [];
  for (const line of lines) {
    if (/^[A-Za-z]/.test(line) || chunks.length === 0) chunks.push(line);
    else chunks[chunks.length - 1] += "\n" + line;
  }
  return chunks
    .map((text) => {
      const m = /^(export\s+)?(async\s+)?function\s+(\w+)\s*\(([^)]*)\)/.exec(text)
        ?? /^(export\s+)?const\s+(\w+)\s*=\s*(async\s*)?\(([^)]*)\)\s*=>/.exec(text);
      if (!m) return null;
      const isConst = text.startsWith("export const") || text.startsWith("const");
      return {
        exported: Boolean(m[1]),
        name: isConst ? m[2] : m[3],
        params: m[4],
        body: text,
      };
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);
}

// The write hook variants (lib/staff.ts) are the gate of every mutating action (scripts/test-demo-throttle.ts).
const GATE = /\b(getOwnerContext|getStaffContext)(ForWrite)?\(/;
// Public entry points and the check each one must contain instead of the membership gate.
const PUBLIC_ACTIONS: Record<string, [string, RegExp]> = {
  "lib/place-order.ts:placeOrder": ["table code of that restaurant", /isValidTableCode\(input\.tableCode\)[\s\S]*code: input\.tableCode, restaurantId: restaurant\.id/],
  "lib/accept-invite.ts:acceptInvite": ["valid invite token", /findValidInvitation\(token\)/],
  "lib/accept-invite.ts:joinInvite": ["session + invite token for the same email", /getSession\([\s\S]*findValidInvitation\(token\)[\s\S]*invitation\.email !== session\.user\.email/],
};

function testSource() {
  console.log("\n== A. Source: every server action reaches a membership gate");
  const files = walk(ROOT).filter((f) => !relative(ROOT, f).startsWith("scripts"));
  const serverFiles = files.filter((f) => /^\s*["']use server["']/.test(readFileSync(f, "utf8")));
  check(`found the "use server" files (${serverFiles.length})`, serverFiles.length >= 10, String(serverFiles.length));
  let exportsSeen = 0;
  for (const file of serverFiles) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const fns = topLevelFunctions(readFileSync(file, "utf8"));
    // Local helpers that reach the gate (iterate: a helper may call another helper).
    const gated = new Set<string>();
    for (let changed = true; changed; ) {
      changed = false;
      for (const f of fns) {
        if (gated.has(f.name)) continue;
        const callsGated = [...gated].some((g) => new RegExp(`\\b${g}\\(`).test(f.body));
        if (GATE.test(f.body) || callsGated) { gated.add(f.name); changed = true; }
      }
    }
    for (const f of fns.filter((x) => x.exported)) {
      exportsSeen++;
      const key = `${rel}:${f.name}`;
      if (PUBLIC_ACTIONS[key]) {
        const [why, marker] = PUBLIC_ACTIONS[key];
        check(`${key}: public by design, checks the ${why}`, marker.test(f.body));
        continue;
      }
      check(`${key}: reaches getOwnerContext/getStaffContext (or their write hook variants)`, gated.has(f.name));
      check(`${key}: no restaurantId/userId/role parameter from the browser`, !/\b(restaurantId|userId|role)\b/.test(f.params), f.params);
      check(`${key}: first parameter is the slug`, /^\s*slug\s*:/.test(f.params), f.params);
    }
  }
  check(`exported server action functions found (${exportsSeen}; 40 at review time)`, exportsSeen >= 40, String(exportsSeen));

  console.log("\n== A. Source: staff pages apply the gate");
  const pages = files.filter((f) => /[\\/]kitchen[\\/]\[slug\][\\/].*page\.tsx$/.test(f));
  check(`found the restaurant staff pages (${pages.length})`, pages.length >= 7, String(pages.length));
  for (const p of pages) {
    const src = readFileSync(p, "utf8");
    const rel = relative(ROOT, p).replace(/\\/g, "/");
    const isBoard = /kitchen\/\[slug\]\/page\.tsx$/.test(rel);
    check(`${rel}: getStaffContext + sign-in redirect + notFound for non-members`,
      /getStaffContext\(slug\)/.test(src) && /redirect\(\{ href: "\/sign-in", locale: await getLocale\(\) \}\)/.test(src) && /notFound\(\)/.test(src));
    if (!isBoard) {
      check(`${rel}: owner-only (KITCHEN and WAITER get notFound)`, /role !== "OWNER"/.test(src) || /statsAccess\(staff\)/.test(src));
    }
  }

  console.log("\n== A. Source: Better Auth HTTP allowlist");
  const route = readFileSync(join(ROOT, "app/api/auth/[...all]/route.ts"), "utf8");
  const allowed = [...route.matchAll(/"((?:GET|POST) \/api\/auth\/[^"]+)"/g)].map((m) => m[1]).sort();
  check("allowlist is exactly get-session, sign-in/email, sign-out",
    json(allowed) === json(["GET /api/auth/get-session", "POST /api/auth/sign-in/email", "POST /api/auth/sign-out"]), json(allowed));
  check("GET and POST both go through isAllowed", (route.match(/isAllowed\(request\)/g) ?? []).length === 2);
  check("no other HTTP method is exported", !/export (async )?function (PUT|PATCH|DELETE)/.test(route));

  // Logging rule, REPO-WIDE (the older scans in test-demo and test-options cover fixed file lists, which
  // is how two full-error logs slipped through): every console call in app code logs fixed text, or a
  // template whose values are on an allowlist, optionally followed by exactly { name: e?.name, code: e?.code }.
  console.log("\n== A. Source: every console call logs only fixed text and { name, code }");
  // s.listed ... s.missing: the dish photo sweep's counts (numbers only, app/api/keep-alive/route.ts).
  const ALLOWED_VALUES = new Set(["label", "input.slug", "table.number", 'tripped.join(",")', "s.listed", "s.orphans", "s.deleted", "s.missing"]);
  const appFiles = files.filter((f) => /^(lib|app|components|i18n)[\\/]|^proxy\.ts$/.test(relative(ROOT, f)));
  let calls = 0;
  for (const f of appFiles) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/console\.(log|info|warn|error|debug)\(([\s\S]*?)\);/g)) {
      calls++;
      const args = m[2].replace(/\s+/g, " ").trim().replace(/,$/, "");
      // `label`: a parameter that every caller passes as a fixed string (lib/invitations.ts logError,
      // lib/inventory-run.ts runAsOwner's LABEL constants).
      // The ONLY allowed addition: `...transactionLimitDetail(e)` (lib/tx-options.ts: for Prisma P2028 only,
      // the "Transaction API error: ..." limit line with timing numbers; nothing for any other error).
      const shape = /^("[^"]*"|`[^`]*`|label)( ?, ?\{ name: e\?\.name, code: e\?\.code(, \.\.\.transactionLimitDetail\(e\))? \})?$/.exec(args);
      const values = [...(shape?.[1].matchAll(/\$\{([^}]*)\}/g) ?? [])].map((v) => v[1].trim());
      const ok = Boolean(shape) && values.every((v) => ALLOWED_VALUES.has(v));
      check(`${relative(ROOT, f).replace(/\\/g, "/")}: console.${m[1]}(${args.slice(0, 70)}${args.length > 70 ? "…" : ""})`, ok);
    }
  }
  check(`console calls found in app code (${calls}; 15 at review time)`, calls >= 15, String(calls));
}

// ---- B. Rules ------------------------------------------------------------------------------------
async function testRules() {
  console.log("\n== B. Rules for every role and status");
  const roles = ["OWNER", "KITCHEN", "WAITER", "owner", "ADMIN", ""];
  const ok = (role: string) => ({ status: "ok" as const, role, restaurant: { id: "r" }, user: { id: "u" } });
  for (const role of roles) {
    check(`ownerFrom(ok, ${role || "(empty)"}) -> ${role === "OWNER" ? "owner" : "null"}`, (ownerFrom(ok(role)) !== null) === (role === "OWNER"));
    check(`statsAccess(ok, ${role || "(empty)"}) -> ${role === "OWNER" ? "ok" : "not-found"}`, statsAccess(ok(role)) === (role === "OWNER" ? "ok" : "not-found"));
  }
  check("ownerFrom(anonymous) and ownerFrom(forbidden) -> null", ownerFrom({ status: "anonymous" }) === null && ownerFrom({ status: "forbidden" }) === null);
  check("statsAccess(anonymous) -> sign-in; statsAccess(forbidden) -> not-found",
    statsAccess({ status: "anonymous" }) === "sign-in" && statsAccess({ status: "forbidden" }) === "not-found");
  const expected: Record<string, string[]> = { OWNER: ["PENDING", "PREPARING", "READY"], KITCHEN: ["PENDING", "PREPARING"], WAITER: ["READY"] };
  check("CAN_ADVANCE is exactly the documented table", json(CAN_ADVANCE) === json(expected), json(CAN_ADVANCE));
  for (const role of ["OWNER", "KITCHEN", "WAITER"] as const) {
    for (const from of ["PENDING", "PREPARING", "READY", "SERVED"]) {
      check(`canAdvance(${role}, ${from}) = ${expected[role].includes(from)}`, canAdvance(role, from) === expected[role].includes(from));
    }
  }
  check("canSeeRecipes: OWNER and KITCHEN only", canSeeRecipes("OWNER") && canSeeRecipes("KITCHEN") && !canSeeRecipes("WAITER") && !canSeeRecipes(""));
  let called = false;
  const r = await runAsOwner(null, async () => { called = true; return { ok: true }; });
  check("runAsOwner(null) -> NOT_ALLOWED and the action never runs", errOf(r) === "NOT_ALLOWED" && !called);
}

// ---- C. Live cross-tenant matrix -----------------------------------------------------------------
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const userIds: string[] = [];

async function makeUser(label: string) {
  const id = randomUUID();
  const now = new Date();
  await prisma.user.create({
    data: { id, name: `Authz ${label}`, email: `authz-${label}-${suffix}@example.invalid`, emailVerified: false, createdAt: now, updatedAt: now },
  });
  userIds.push(id);
  return id;
}

async function makeWorld(label: "a" | "b") {
  const r = await prisma.restaurant.create({ data: { name: `Authz ${label} ${suffix}`, slug: `authz-test-${label}-${suffix}` } });
  restaurantIds.push(r.id);
  const category = await prisma.category.create({ data: { name: `Cat ${label}`, restaurantId: r.id } });
  const dish = await prisma.menuItem.create({ data: { name: `Dish ${label}`, price: 5000, restaurantId: r.id, categoryId: category.id } });
  const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: generateTableCode() } });
  const g = await addGroup(r.id, dish.id, { name: "Size", required: false, firstChoice: { name: "Large", priceDelta: "5" } });
  if (!g.ok) throw new Error(`setup addGroup ${label}: ${g.error}`);
  const group = await prisma.optionGroup.findFirstOrThrow({ where: { menuItemId: dish.id } });
  const choice = await prisma.optionChoice.findFirstOrThrow({ where: { groupId: group.id } });
  const ing = await addIngredient(r.id, { name: "Flour", displayUnit: "KG", lowStockThreshold: "" });
  if (!ing.ok) throw new Error(`setup addIngredient ${label}: ${ing.error}`);
  const ingredient = await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: r.id } });
  const dl = await addDishRecipeLine(r.id, dish.id, { ingredientId: ingredient.id, quantity: "0.1" });
  const cl = await addChoiceRecipeLine(r.id, choice.id, { ingredientId: ingredient.id, quantity: "0.05" });
  if (!dl.ok || !cl.ok) throw new Error(`setup recipe ${label}`);
  const dishLine = await prisma.recipeLine.findFirstOrThrow({ where: { menuItemId: dish.id } });
  const choiceLine = await prisma.choiceRecipeLine.findFirstOrThrow({ where: { optionChoiceId: choice.id } });
  const order = await prisma.order.create({
    data: { restaurantId: r.id, tableId: table.id, items: { create: [{ name: dish.name, unitPrice: 5000, quantity: 1, menuItemId: dish.id }] } },
  });
  return { r, dish, table, group, choice, ingredient, dishLine, choiceLine, order };
}

async function snapshot(restaurantId: string) {
  return json({
    restaurant: await prisma.restaurant.findUnique({ where: { id: restaurantId } }),
    tables: await prisma.diningTable.findMany({ where: { restaurantId }, orderBy: { id: "asc" } }),
    dishes: await prisma.menuItem.findMany({
      where: { restaurantId }, orderBy: { id: "asc" },
      include: {
        recipeLines: { orderBy: { id: "asc" } },
        optionGroups: { orderBy: { id: "asc" }, include: { choices: { orderBy: { id: "asc" }, include: { recipeLines: { orderBy: { id: "asc" } } } } } },
      },
    }),
    ingredients: await prisma.ingredient.findMany({ where: { restaurantId }, orderBy: { id: "asc" } }),
    movements: await prisma.stockMovement.count({ where: { restaurantId } }),
    orders: await prisma.order.findMany({ where: { restaurantId }, orderBy: { id: "asc" }, select: { id: true, status: true, costComplete: true } }),
    invitations: await prisma.invitation.count({ where: { restaurantId } }),
  });
}

async function testLive() {
  console.log("\n== C. Live: restaurant A's context on restaurant B's objects");
  const ownerA = await makeUser("owner");
  const a = await makeWorld("a");
  const b = await makeWorld("b");
  const A = a.r.id;
  // Test hook for the leftover finder: AUTHZ_CRASH_AFTER_SETUP=1 exits HERE, skipping the cleanup in
  // `finally`, so scripts/find-test-leftovers.ts can be shown to recognize and delete what is left.
  if (process.env.AUTHZ_CRASH_AFTER_SETUP === "1") {
    console.log("AUTHZ_CRASH_AFTER_SETUP=1: exiting without cleanup (deliberate)");
    process.exit(3);
  }
  const before = await snapshot(b.r.id);
  const key = () => randomUUID();
  const ops: [string, () => Promise<{ ok: boolean; error?: string }>, string][] = [
    ["tables: regenerateCode(B's table)", () => regenerateCode(A, b.table.id), "NOT_FOUND"],
    ["tables: deleteTable(B's table)", () => deleteTable(A, b.table.id), "NOT_FOUND"],
    ["options: addGroup on B's dish", () => addGroup(A, b.dish.id, { name: "X", required: true, firstChoice: { name: "y", priceDelta: "" } }), "NOT_FOUND"],
    ["options: updateGroup(B's group)", () => updateGroup(A, b.group.id, { name: "X", required: true }), "NOT_FOUND"],
    ["options: deleteGroup(B's group)", () => deleteGroup(A, b.group.id), "NOT_FOUND"],
    ["options: moveGroup(B's group)", () => moveGroup(A, b.group.id, "up"), "NOT_FOUND"],
    ["options: addChoice to B's group", () => addChoice(A, b.group.id, { name: "Z", priceDelta: "" }), "NOT_FOUND"],
    ["options: updateChoice(B's choice)", () => updateChoice(A, b.choice.id, { name: "Z", priceDelta: "1" }), "NOT_FOUND"],
    ["options: deleteChoice(B's choice)", () => deleteChoice(A, b.choice.id), "NOT_FOUND"],
    ["options: moveChoice(B's choice)", () => moveChoice(A, b.choice.id, "down"), "NOT_FOUND"],
    ["options: setChoiceAvailability(B's choice)", () => setChoiceAvailability(A, b.choice.id, false), "NOT_FOUND"],
    ["recipes: add line to B's dish", () => addDishRecipeLine(A, b.dish.id, { ingredientId: a.ingredient.id, quantity: "1" }), "NOT_FOUND"],
    ["recipes: add B's ingredient to A's dish", () => addDishRecipeLine(A, a.dish.id, { ingredientId: b.ingredient.id, quantity: "1" }), "NOT_FOUND"],
    ["recipes: update B's dish line", () => updateDishRecipeLine(A, b.dishLine.id, { quantity: "9" }), "NOT_FOUND"],
    ["recipes: remove B's dish line", () => removeDishRecipeLine(A, b.dishLine.id), "NOT_FOUND"],
    ["recipes: add line to B's choice", () => addChoiceRecipeLine(A, b.choice.id, { ingredientId: a.ingredient.id, quantity: "1" }), "NOT_FOUND"],
    ["recipes: add B's ingredient to A's choice", () => addChoiceRecipeLine(A, a.choice.id, { ingredientId: b.ingredient.id, quantity: "1" }), "NOT_FOUND"],
    ["recipes: update B's choice line", () => updateChoiceRecipeLine(A, b.choiceLine.id, { quantity: "9" }), "NOT_FOUND"],
    ["recipes: remove B's choice line", () => removeChoiceRecipeLine(A, b.choiceLine.id), "NOT_FOUND"],
    ["inventory: updateIngredient(B's)", () => updateIngredient(A, b.ingredient.id, { name: "Hacked", displayUnit: "KG", lowStockThreshold: "" }), "NOT_FOUND"],
    ["inventory: archiveIngredient(B's)", () => archiveIngredient(A, b.ingredient.id), "NOT_FOUND"],
    ["inventory: unarchiveIngredient(B's)", () => unarchiveIngredient(A, b.ingredient.id), "NOT_FOUND"],
    ["inventory: restock(B's)", () => restock(A, b.ingredient.id, { quantity: "5", cost: "10", note: "", idempotencyKey: key(), userId: ownerA }), "NOT_FOUND"],
    ["inventory: recordWaste(B's)", () => recordWaste(A, b.ingredient.id, { quantity: "1", note: "", idempotencyKey: key(), userId: ownerA }), "NOT_FOUND"],
    ["inventory: stocktake(B's)", () => stocktake(A, b.ingredient.id, { counted: "0", note: "", idempotencyKey: key(), userId: ownerA }), "NOT_FOUND"],
  ];
  // Dish photos (lib/dish-photo-core.ts) on the in-memory Blob store: no Vercel Blob operation.
  const photoStore = mockBlobStore();
  const photoFull = new Uint8Array(readFileSync("scripts/fixtures/photos/full.webp"));
  const photoThumb = new Uint8Array(readFileSync("scripts/fixtures/photos/thumb.webp"));
  const photoAs = (role: string, isDemo = false): PhotoStaff => ({ status: "ok", role, restaurant: { id: A, isDemo } });
  const deleted = async (n: Promise<number>) => ((await n) > 0 ? { ok: true } : { ok: false, error: "NOT_FOUND" });
  ops.push(
    ["photos: upload to B's dish", () => setDishPhotoAs(photoAs("OWNER"), b.dish.id, photoFull, photoThumb, photoStore), "NOT_FOUND"],
    ["photos: remove B's photo", () => removeDishPhotoAs(photoAs("OWNER"), b.dish.id, photoStore), "NOT_FOUND"],
    ["photos: delete B's dish with its photo", () => deleted(deleteDishWithPhoto({ id: A, isDemo: false }, b.dish.id, photoStore)), "NOT_FOUND"],
  );
  for (const [label, op, want] of ops) {
    startStep(label);
    const got = errOf(await op());
    check(`${label} from A -> ${want}`, got === want, got);
  }

  startStep("orders: cross-tenant and roles");
  const staffA = (role: string) => ({ status: "ok" as const, role, restaurant: { id: A }, user: { id: ownerA } });
  for (const role of ["OWNER", "KITCHEN", "WAITER"]) {
    for (const from of ["PENDING", "PREPARING", "READY"]) {
      const got = errOf(await advanceOrderAs(staffA(role), b.order.id, from));
      const want = canAdvance(role as "OWNER", from) ? "ALREADY_MOVED" : "NOT_ALLOWED"; // B's order matches nothing in A
      check(`advance B's order as A ${role} from ${from} -> ${want}`, got === want, got);
    }
  }
  const rolesOnA: [string, string, string][] = [
    ["WAITER", "PENDING", "NOT_ALLOWED"], ["WAITER", "PREPARING", "NOT_ALLOWED"], ["KITCHEN", "READY", "NOT_ALLOWED"],
    ["ADMIN", "PENDING", "NOT_ALLOWED"], ["OWNER", "SERVED", "NOT_ALLOWED"], ["OWNER", "toString", "NOT_ALLOWED"], ["OWNER", "__proto__", "NOT_ALLOWED"],
  ];
  for (const [role, from, want] of rolesOnA) {
    const got = errOf(await advanceOrderAs(staffA(role), a.order.id, from));
    check(`advance A's own order as ${role} from ${from} -> ${want}`, got === want, got);
  }
  check("advance as anonymous / forbidden -> NOT_ALLOWED",
    errOf(await advanceOrderAs({ status: "anonymous" }, a.order.id, "PENDING")) === "NOT_ALLOWED"
    && errOf(await advanceOrderAs({ status: "forbidden" }, a.order.id, "PENDING")) === "NOT_ALLOWED");
  startStep("photos: roles and demo");
  for (const role of ["KITCHEN", "WAITER", "ADMIN"]) {
    check(`photo upload on A's own dish as ${role} -> NOT_ALLOWED`, errOf(await setDishPhotoAs(photoAs(role), a.dish.id, photoFull, photoThumb, photoStore)) === "NOT_ALLOWED");
    check(`photo remove on A's own dish as ${role} -> NOT_ALLOWED`, errOf(await removeDishPhotoAs(photoAs(role), a.dish.id, photoStore)) === "NOT_ALLOWED");
  }
  check("photo upload as anonymous / forbidden -> NOT_ALLOWED",
    errOf(await setDishPhotoAs({ status: "anonymous" }, a.dish.id, photoFull, photoThumb, photoStore)) === "NOT_ALLOWED"
    && errOf(await setDishPhotoAs({ status: "forbidden" }, a.dish.id, photoFull, photoThumb, photoStore)) === "NOT_ALLOWED");
  check("photo upload in a demo restaurant -> DEMO_RESTRICTED", errOf(await setDishPhotoAs(photoAs("OWNER", true), a.dish.id, photoFull, photoThumb, photoStore)) === "DEMO_RESTRICTED");
  check("...and nothing was uploaded", photoStore.files.size === 0, String(photoStore.files.size));
  const aStill = await prisma.order.findUniqueOrThrow({ where: { id: a.order.id }, select: { status: true } });
  check("A's order is still PENDING after the refusals", aStill.status === "PENDING", aStill.status);

  startStep("public ordering: cross-tenant");
  const po = async (slug: string, tableCode: string, items: unknown[]) => errOf(await placeOrder({ slug, tableCode, items: items as never }));
  check("placeOrder: A's slug + B's table code -> INVALID_ORDER", (await po(a.r.slug, b.table.code, [{ id: a.dish.id, quantity: 1 }])) === "INVALID_ORDER");
  check("placeOrder: A's slug and table + B's dish -> ITEMS_UNAVAILABLE", (await po(a.r.slug, a.table.code, [{ id: b.dish.id, quantity: 1 }])) === "ITEMS_UNAVAILABLE");
  check("placeOrder: A's dish + B's choice -> INVALID_ORDER", (await po(a.r.slug, a.table.code, [{ id: a.dish.id, quantity: 1, choiceIds: [b.choice.id] }])) === "INVALID_ORDER");
  check("placeOrder: unknown slug -> INVALID_ORDER", (await po(`authz-none-${suffix}`, a.table.code, [{ id: a.dish.id, quantity: 1 }])) === "INVALID_ORDER");

  // The one public route handler besides sign-in and the crons: the order status (app/api/order-status).
  const statusOf = async (slug: string, tableCode: string, orderId: string) => (await readOrderStatus({ slug, tableCode, orderId }))?.status ?? "none";
  check("order status: A's order with A's slug and table -> readable", (await statusOf(a.r.slug, a.table.code, a.order.id)) === "PENDING");
  check("order status: B's table code -> nothing", (await statusOf(a.r.slug, b.table.code, a.order.id)) === "none");
  check("order status: B's slug and table -> nothing", (await statusOf(b.r.slug, b.table.code, a.order.id)) === "none");
  const statusRoute = readFileSync(join(ROOT, "app/api/order-status/route.ts"), "utf8");
  check("order status route: POST only, rate limited before the read",
    !/export (async )?function (GET|PUT|PATCH|DELETE)/.test(statusRoute) && statusRoute.indexOf("orderStatusAllowed(") < statusRoute.indexOf("await readOrderStatus("));

  // The kitchen channel token (app/api/realtime-token): members only, the restaurant from the membership.
  const tokenRoute = readFileSync(join(ROOT, "app/api/realtime-token/route.ts"), "utf8");
  check("realtime token route: POST only, staff gate before the token, restaurant id from the membership",
    !/export (async )?function (GET|PUT|PATCH|DELETE)/.test(tokenRoute) && tokenRoute.indexOf("await getStaffContext(") > 0
    && tokenRoute.indexOf("await getStaffContext(") < tokenRoute.indexOf("mintKitchenToken(signing") && tokenRoute.includes("mintKitchenToken(signing, staff.restaurant.id,"));

  // The board's "can I refresh?" (app/api/board-status): POST only, nothing but a status code.
  const boardRoute = readFileSync(join(ROOT, "app/api/board-status/route.ts"), "utf8");
  check("board status route: POST only, staff gate, no body in any answer",
    !/export (async )?function (GET|PUT|PATCH|DELETE)/.test(boardRoute) && boardRoute.includes("await getStaffContext(") && boardRoute.includes("new Response(null,") && !boardRoute.includes("Response.json"));

  startStep("lists never cross");
  const listA = await listInventory(A);
  check("A's inventory list never contains B's ingredient", !listA.some((i) => i.id === b.ingredient.id) && listA.length === 1, String(listA.length));

  startStep("B unchanged");
  const after = await snapshot(b.r.id);
  check("restaurant B is byte-for-byte unchanged (tables, dishes, options, recipes, ingredients, movements, orders, invitations)", before === after);

  startStep("positive controls");
  // Same calls with A's own ids succeed, so the refusals above are not vacuous.
  check("control: regenerateCode(A's table) -> ok", errOf(await regenerateCode(A, a.table.id)) === "ok");
  check("control: setChoiceAvailability(A's choice) -> ok", errOf(await setChoiceAvailability(A, a.choice.id, false)) === "ok");
  check("control: updateDishRecipeLine(A's line) -> ok", errOf(await updateDishRecipeLine(A, a.dishLine.id, { quantity: "0.2" })) === "ok");
  check("control: restock(A's ingredient) -> ok", errOf(await restock(A, a.ingredient.id, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId: ownerA })) === "ok");
  check("control: A's OWNER starts A's order -> ok", errOf(await advanceOrderAs(staffA("OWNER"), a.order.id, "PENDING")) === "ok");
  check("control: setAutoHideOutOfStock(A) -> ok", errOf(await setAutoHideOutOfStock(A, true)) === "ok");
  check("control: A's OWNER uploads a photo to A's dish -> ok", errOf(await setDishPhotoAs(photoAs("OWNER"), a.dish.id, photoFull, photoThumb, photoStore)) === "ok" && photoStore.files.size === 2);
  await prisma.throttleBucket.deleteMany({ where: { key: { in: [`dish-photo:h:${A}`, `dish-photo:d:${A}`] } } }); // the photo upload budget used above

  startStep("demo restrictions");
  const demo = await prisma.restaurant.create({ data: { name: `Authz demo ${suffix}`, slug: `authz-test-d-${suffix}`, isDemo: true } });
  restaurantIds.push(demo.id);
  check("createInvitation in a demo restaurant -> DEMO_RESTRICTED",
    errOf(await createInvitation({ id: demo.id, isDemo: true }, ownerA, `authz-invitee-${suffix}@example.invalid`, "KITCHEN")) === "DEMO_RESTRICTED");
  check("...and no invitation row was created", (await prisma.invitation.count({ where: { restaurantId: demo.id } })) === 0);
}

async function main() {
  let cleanupFailed = false;
  try {
    startStep("testSource");
    testSource();
    startStep("testRules");
    await testRules();
    startStep("testLive");
    await testLive();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = await countLeft(prisma, restaurantIds, userIds);
      const leftInvites = await prisma.invitation.count({ where: { restaurantId: { in: restaurantIds } } });
      const total = Object.values(left).reduce((s, n) => s + n, 0) + leftInvites;
      console.log(`\nCleanup: ${restaurantIds.length} restaurants, ${userIds.length} users; leftover rows ${total} ${json({ ...left, invitations: leftInvites })}`);
      if (total !== 0) cleanupFailed = true;
    } catch (error) {
      cleanupFailed = true;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed${cleanupFailed ? "; CLEANUP FAILED" : ""}.`);
  if (failures > 0 || cleanupFailed) process.exit(1);
}

main();
