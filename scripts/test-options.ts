// Automated test for dish options and order-line notes (inventory step 2). Runs in THROWAWAY
// restaurants (random slugs) with throwaway accounts, and deletes everything in `finally`
// (with proof of zero leftover rows). Exits non-zero on any failure.
//
//   npx tsx --env-file=.env scripts/test-options.ts
//   npx tsx scripts/with-server.ts scripts/test-options.ts   -> also the HTTP part: starts
//     `next start -p 3100`, sets BASE_URL, and always stops the server (needs `npm run build`)
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { reportFailure, startStep } from "./test-report";
import { ownerFrom } from "../lib/owner";
import { runAsOwner } from "../lib/inventory-run";
import { placeOrder } from "../lib/place-order";
import { normalizeNote, MAX_NOTE } from "../lib/order-note";
import { parsePriceDelta } from "../lib/price";
import { generateTableCode } from "../lib/table-code";
import { getKpis, getLocalToday, getTopDishes } from "../lib/stats-core";
import { resolveRange } from "../lib/stats-range";
import {
  addChoice,
  addGroup,
  deleteChoice,
  deleteGroup,
  MAX_CHOICES,
  MAX_GROUPS,
  moveChoice,
  moveGroup,
  setChoiceAvailability,
  updateChoice,
  updateGroup,
  type OptionResult,
} from "../lib/menu-options-core";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const TEST_IP_PREFIX = "203.0.113.";
const RECIPE_PROBE = `recipeprobe${suffix}`;
const NOTE_PROBE = `noteprobe${suffix}`;

const err = (r: OptionResult) => (r.ok ? "ok" : r.error);
const idOf = (r: OptionResult) => {
  if (!r.ok || !r.id) throw new Error(`expected ok with id, got ${JSON.stringify(r)}`);
  return r.id;
};
const NONE = { en: "", fr: "", ar: "" };

// ---- Helpers -------------------------------------------------------------------------------

async function makeRestaurant(label: string) {
  const r = await prisma.restaurant.create({
    data: { name: `Options Test ${label} ${suffix}`, slug: `opt-test-${label}-${suffix}` },
    select: { id: true, slug: true, name: true },
  });
  restaurantIds.push(r.id);
  const category = await prisma.category.create({ data: { name: `Mains ${suffix}`, restaurantId: r.id } });
  return { ...r, categoryId: category.id };
}

async function makeDish(r: { id: string; categoryId: string }, name: string, price: number, extra: { recipeNotes?: string } = {}) {
  return prisma.menuItem.create({
    data: { name, price, restaurantId: r.id, categoryId: r.categoryId, ...extra },
    select: { id: true, name: true, price: true },
  });
}

async function makeUser(role: string) {
  const email = `opt-${role.toLowerCase()}-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  userEmails.push(email);
  const res = await auth.api.signUpEmail({ body: { name: `Opt ${role}`, email, password } });
  return { id: res.user.id, email, password };
}

// Every order gets a fresh table, so the per-table limits never interfere with these checks.
let tableNumber = 0;
async function freshTable(restaurantId: string) {
  return prisma.diningTable.create({
    data: { restaurantId, number: ++tableNumber, code: generateTableCode() },
    select: { id: true, code: true },
  });
}

type Line = { id: string; quantity: number; choiceIds?: unknown; note?: unknown };
async function order(r: { id: string; slug: string }, items: Line[]) {
  const t = await freshTable(r.id);
  return placeOrder({ slug: r.slug, tableCode: t.code, items: items as never });
}
const code = (res: Awaited<ReturnType<typeof placeOrder>>) => (res.ok ? "ok" : res.error);

async function linesOf(orderId: string) {
  return prisma.orderItem.findMany({
    where: { orderId },
    orderBy: { id: "asc" },
    select: {
      id: true,
      name: true,
      unitPrice: true,
      quantity: true,
      note: true,
      choices: {
        orderBy: { sortOrder: "asc" },
        select: { groupName: true, choiceName: true, priceDelta: true, sortOrder: true, optionChoiceId: true },
      },
    },
  });
}

// Captures console output while `fn` runs (to prove notes never reach a log line).
async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string }> {
  const out: string[] = [];
  const saved = { error: console.error, warn: console.warn, log: console.log };
  const grab = (...args: unknown[]) => out.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a, Object.getOwnPropertyNames(a ?? {})))).join(" "));
  console.error = grab;
  console.warn = grab;
  console.log = grab;
  try {
    return { result: await fn(), logs: out.join("\n") };
  } finally {
    Object.assign(console, saved);
  }
}

// ---- 1. Pure rules ---------------------------------------------------------------------------

function testPure() {
  console.log("\n== Note rules and parsePriceDelta (pure)");
  const n = (v: unknown) => normalizeNote(v);
  check("200 characters -> accepted unchanged", eq(n("a".repeat(200)), { ok: true, note: "a".repeat(200) }));
  check("201 characters -> NOTE_TOO_LONG", eq(n("a".repeat(201)), { ok: false, error: "NOTE_TOO_LONG" }));
  check("200 visible characters plus invisible ones -> accepted (counted after cleaning)", eq(n("a".repeat(200) + "​‮"), { ok: true, note: "a".repeat(200) }));
  check("whitespace collapsed and trimmed", eq(n("  no \n\t salt   please  "), { ok: true, note: "no salt please" }));
  check("bidi overrides/isolates stripped (U+202A-202E, U+2066-2069)", eq(n("a‪b‫c‬d‭e‮f⁦g⁧h⁨i⁩j"), { ok: true, note: "abcdefghij" }));
  check("zero-width characters stripped (U+200B-200D, U+2060, U+FEFF)", eq(n("no​ s‌alt‍⁠﻿"), { ok: true, note: "no salt" }));
  check("bidi marks and other invisibles stripped (U+200E, U+200F, U+061C, U+180E)", eq(n("no‎ ‏sa؜lt᠎"), { ok: true, note: "no salt" }));
  check("control characters stripped (C0, DEL, C1)", eq(n("no\u0000\u0007 salt\u007F\u009B"), { ok: true, note: "no salt" }));
  check("only invisible characters -> no note (null)", eq(n("​ ‮ \n"), { ok: true, note: null }));
  check("Arabic text kept as typed", eq(n("بدون ملح"), { ok: true, note: "بدون ملح" }));
  check("absent note -> null", eq(n(undefined), { ok: true, note: null }));
  check(`MAX_NOTE is 200`, MAX_NOTE === 200);

  const p = parsePriceDelta;
  check("parsePriceDelta: 0 allowed", p("0") === 0 && p("0,00") === 0);
  check("parsePriceDelta: 5 -> 500, 5,50 -> 550, 12.5 -> 1250", p("5") === 500 && p("5,50") === 550 && p("12.5") === 1250);
  check("parsePriceDelta: Arabic-Indic digits and decimal sign (٥٫٥٠ -> 550)", p("٥٫٥٠") === 550);
  check("parsePriceDelta: max 99999.99 -> 9,999,999", p("99999.99") === 9_999_999);
  check("parsePriceDelta: rejects negative, too large, 3 decimals, text, blank", [p("-1"), p("100000"), p("1.234"), p("abc"), p("")].every((v) => v === null));
}

// ---- 2. Option CRUD, limits, names, translations ---------------------------------------------------

async function testCrud(a: Awaited<ReturnType<typeof makeRestaurant>>) {
  console.log("\n== Option groups and choices (owner core)");
  const dish = await makeDish(a, `Limits dish ${suffix}`, 5000);
  const rid = a.id;
  const first = (name: string, priceDelta = "") => ({ name, priceDelta });

  check("addGroup: empty name -> NAME_EMPTY", err(await addGroup(rid, dish.id, { name: "  ", required: true, firstChoice: first("x") })) === "NAME_EMPTY");
  check("addGroup: 61-character name -> OPTION_NAME_TOO_LONG", err(await addGroup(rid, dish.id, { name: "g".repeat(61), required: true, firstChoice: first("x") })) === "OPTION_NAME_TOO_LONG");
  check("addGroup: 61-character translation -> OPTION_NAME_TOO_LONG", err(await addGroup(rid, dish.id, { name: "G", required: true, translations: { fr: "f".repeat(61) }, firstChoice: first("x") })) === "OPTION_NAME_TOO_LONG");
  check("addGroup: first choice with empty name -> NAME_EMPTY", err(await addGroup(rid, dish.id, { name: "G", required: true, firstChoice: first("") })) === "NAME_EMPTY");
  check("addGroup: negative first-choice price -> PRICE_DELTA_INVALID", err(await addGroup(rid, dish.id, { name: "G", required: true, firstChoice: first("x", "-1") })) === "PRICE_DELTA_INVALID");
  check("...no group was created by any rejected call", (await prisma.optionGroup.count({ where: { menuItemId: dish.id } })) === 0);

  const g1 = idOf(await addGroup(rid, dish.id, { name: "g".repeat(60), required: true, firstChoice: first("c".repeat(60)) }));
  check("addGroup: 60-character names accepted, with its first choice", (await prisma.optionChoice.count({ where: { groupId: g1 } })) === 1);
  check("addGroup: same name ignoring case -> NAME_TAKEN", err(await addGroup(rid, dish.id, { name: "G".repeat(60), required: false, firstChoice: first("x") })) === "NAME_TAKEN");
  const g2 = idOf(await addGroup(rid, dish.id, { name: "Two", required: false, firstChoice: first("x") }));
  const g3 = idOf(await addGroup(rid, dish.id, { name: "Three", required: true, firstChoice: first("x") }));
  check(`addGroup: a ${MAX_GROUPS + 1}th group -> GROUP_LIMIT`, err(await addGroup(rid, dish.id, { name: "Four", required: true, firstChoice: first("x") })) === "GROUP_LIMIT");
  check("updateGroup: renaming onto a sibling's name (any case) -> NAME_TAKEN", err(await updateGroup(rid, g3, { name: "two", required: true, translations: NONE })) === "NAME_TAKEN");
  check("updateGroup: keeping its own name -> ok", err(await updateGroup(rid, g3, { name: "Three", required: false, translations: NONE })) === "ok");

  // Choices: duplicates, prices, limit (also under concurrency).
  check("addChoice: same name ignoring case -> NAME_TAKEN", err(await addChoice(rid, g3, { name: "X", priceDelta: "" })) === "NAME_TAKEN");
  check("addChoice: price 'abc' -> PRICE_DELTA_INVALID", err(await addChoice(rid, g3, { name: "y", priceDelta: "abc" })) === "PRICE_DELTA_INVALID");
  check("addChoice: price 100000 -> PRICE_DELTA_INVALID", err(await addChoice(rid, g3, { name: "y", priceDelta: "100000" })) === "PRICE_DELTA_INVALID");
  check("addChoice: 61-character name -> OPTION_NAME_TOO_LONG", err(await addChoice(rid, g3, { name: "y".repeat(61), priceDelta: "" })) === "OPTION_NAME_TOO_LONG");
  for (let i = 2; i <= MAX_CHOICES - 2; i++) await addChoice(rid, g3, { name: `c${i}`, priceDelta: "" });
  const burst = await Promise.all(Array.from({ length: 5 }, (_, i) => addChoice(rid, g3, { name: `burst${i}`, priceDelta: "" })));
  const total = await prisma.optionChoice.count({ where: { groupId: g3 } });
  check(`5 simultaneous adds at ${MAX_CHOICES - 2} choices: exactly 2 ok, 3 CHOICE_LIMIT, ${MAX_CHOICES} in the group`,
    burst.filter((r) => r.ok).length === 2 && burst.filter((r) => err(r) === "CHOICE_LIMIT").length === 3 && total === MAX_CHOICES, `total ${total}`);

  // Last choice.
  const only = await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g2 }, select: { id: true } });
  check("deleteChoice: a group's last choice -> LAST_CHOICE (group keeps 1 to 12)", err(await deleteChoice(rid, only.id)) === "LAST_CHOICE");
  check("...the choice still exists", (await prisma.optionChoice.count({ where: { id: only.id } })) === 1);

  // Moves.
  await moveGroup(rid, g3, "up");
  const order1 = (await prisma.optionGroup.findMany({ where: { menuItemId: dish.id }, orderBy: { sortOrder: "asc" }, select: { id: true } })).map((g) => g.id);
  check("moveGroup up: Three now before Two", eq(order1, [g1, g3, g2]));
  check("moveGroup up on the first group: no change", err(await moveGroup(rid, g1, "up")) === "ok");
  const g3choices = await prisma.optionChoice.findMany({ where: { groupId: g3 }, orderBy: { sortOrder: "asc" }, select: { id: true } });
  await moveChoice(rid, g3choices[1].id, "up");
  const after = await prisma.optionChoice.findMany({ where: { groupId: g3 }, orderBy: { sortOrder: "asc" }, select: { id: true } });
  check("moveChoice up: second choice is now first", after[0].id === g3choices[1].id && after[1].id === g3choices[0].id);

  // Translations: saved, blank deletes.
  const t = idOf(await addChoice(rid, g2, { name: "Base", priceDelta: "1", translations: { fr: "Base FR", ar: "قاعدة" } }));
  check("addChoice: translations saved (fr, ar)", (await prisma.optionChoiceTranslation.count({ where: { choiceId: t } })) === 2);
  await updateChoice(rid, t, { name: "Base", priceDelta: "1", translations: { fr: "Base FR 2", ar: "" } });
  const trs = await prisma.optionChoiceTranslation.findMany({ where: { choiceId: t }, select: { locale: true, name: true } });
  check("updateChoice: blank Arabic translation deleted, French updated", eq(trs, [{ locale: "fr", name: "Base FR 2" }]));
  await updateGroup(rid, g2, { name: "Two", required: false, translations: { en: "Two EN", fr: "", ar: "" } });
  await updateGroup(rid, g2, { name: "Two", required: false, translations: NONE });
  check("updateGroup: blank translations delete them all", (await prisma.optionGroupTranslation.count({ where: { groupId: g2 } })) === 0);

  check("setChoiceAvailability false -> stored", err(await setChoiceAvailability(rid, t, false)) === "ok" &&
    (await prisma.optionChoice.findUniqueOrThrow({ where: { id: t } })).isAvailable === false);

  // Delete group cascades to its choices and translations.
  await addChoice(rid, g1, { name: "Trans", priceDelta: "", translations: { fr: "Trad" } });
  const g1choices = (await prisma.optionChoice.findMany({ where: { groupId: g1 }, select: { id: true } })).map((c) => c.id);
  check("deleteGroup -> ok", err(await deleteGroup(rid, g1)) === "ok");
  check("...its choices and their translations are gone (cascade)",
    (await prisma.optionChoice.count({ where: { id: { in: g1choices } } })) === 0 &&
    (await prisma.optionChoiceTranslation.count({ where: { choiceId: { in: g1choices } } })) === 0);
  check("deleteGroup again -> NOT_FOUND", err(await deleteGroup(rid, g1)) === "NOT_FOUND");
  return { dishId: dish.id, groupId: g2 };
}

// ---- 3. Cross-tenant isolation (owner core) -------------------------------------------------------

async function testCrossTenant(a: { id: string }, b: Awaited<ReturnType<typeof makeRestaurant>>) {
  console.log("\n== Cross-tenant: restaurant A's owner cannot touch B's options");
  const bDish = await makeDish(b, `B dish ${suffix}`, 3000);
  const bGroup = idOf(await addGroup(b.id, bDish.id, { name: "B group", required: true, firstChoice: { name: "B one", priceDelta: "1" } }));
  const bChoice = idOf(await addChoice(b.id, bGroup, { name: "B two", priceDelta: "2" }));
  const snapshot = async () => prisma.optionGroup.findMany({
    where: { menuItemId: bDish.id },
    select: { name: true, required: true, sortOrder: true, choices: { orderBy: { id: "asc" }, select: { name: true, priceDelta: true, isAvailable: true, sortOrder: true } } },
  });
  const before = await snapshot();
  const ops: [string, () => Promise<OptionResult>][] = [
    ["addGroup on B's dish", () => addGroup(a.id, bDish.id, { name: "Hack", required: true, firstChoice: { name: "x", priceDelta: "" } })],
    ["updateGroup", () => updateGroup(a.id, bGroup, { name: "Hack", required: false, translations: NONE })],
    ["moveGroup", () => moveGroup(a.id, bGroup, "down")],
    ["deleteGroup", () => deleteGroup(a.id, bGroup)],
    ["addChoice", () => addChoice(a.id, bGroup, { name: "Hack", priceDelta: "" })],
    ["updateChoice", () => updateChoice(a.id, bChoice, { name: "Hack", priceDelta: "9" })],
    ["moveChoice", () => moveChoice(a.id, bChoice, "up")],
    ["setChoiceAvailability", () => setChoiceAvailability(a.id, bChoice, false)],
    ["deleteChoice", () => deleteChoice(a.id, bChoice)],
  ];
  for (const [name, op] of ops) check(`${name} with B's id from A -> NOT_FOUND`, err(await op()) === "NOT_FOUND");
  check("...and B's options are unchanged", eq(before, await snapshot()));
  return { bDish: bDish.id, bChoice };
}

// ---- 4. Ordering with options and notes --------------------------------------------------------

async function testOrdering(a: Awaited<ReturnType<typeof makeRestaurant>>, foreign: { bChoice: string }) {
  console.log("\n== placeOrder with options and notes");
  const rid = a.id;
  const bolognese = await makeDish(a, `Bolognese ${suffix}`, 9000, { recipeNotes: `Simmer slowly ${RECIPE_PROBE}` });
  const salad = await makeDish(a, `Salad ${suffix}`, 4000);
  const pizza = await makeDish(a, `Pizza ${suffix}`, 7000);
  const gnocchi = await makeDish(a, `Gnocchi ${suffix}`, 8000);

  const pasta = idOf(await addGroup(rid, bolognese.id, {
    name: "Pasta", required: true, translations: { fr: "Pâtes", en: "", ar: "" },
    firstChoice: { name: "Spaghetti", priceDelta: "", translations: { fr: "Spaghettis" } },
  }));
  const spaghetti = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: pasta }, select: { id: true } })).id;
  const bucatini = idOf(await addChoice(rid, pasta, { name: "Bucatini", priceDelta: "5" }));
  const linguine = idOf(await addChoice(rid, pasta, { name: "Linguine", priceDelta: "12,50" }));
  await setChoiceAvailability(rid, linguine, false);
  const extras = idOf(await addGroup(rid, bolognese.id, { name: "Extras", required: false, firstChoice: { name: "Extra cheese", priceDelta: "3" } }));
  const cheese = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: extras }, select: { id: true } })).id;
  const truffle = idOf(await addChoice(rid, extras, { name: "Truffle", priceDelta: "99999.99" }));
  const pizzaSize = idOf(await addGroup(rid, pizza.id, { name: "Size", required: true, firstChoice: { name: "Large", priceDelta: "2" } }));
  const large = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: pizzaSize }, select: { id: true } })).id;
  const gGroup = idOf(await addGroup(rid, gnocchi.id, { name: "Sauce", required: true, firstChoice: { name: "Pesto", priceDelta: "" } }));
  const pesto = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: gGroup }, select: { id: true } })).id;
  await setChoiceAvailability(rid, pesto, false);

  // Backward compatibility: no choiceIds, no note.
  const plain = await order(a, [{ id: salad.id, quantity: 2 }]);
  check("old line shape { id, quantity } still works", plain.ok);
  if (plain.ok) {
    const [l] = await linesOf(plain.orderId);
    check("...unitPrice = dish price, no note, no choices", l.unitPrice === 4000 && l.note === null && l.choices.length === 0 && l.quantity === 2);
  }

  // Price math and snapshots (choice ids given in REVERSE group order on purpose).
  const priced = await order(a, [{ id: bolognese.id, quantity: 2, choiceIds: [cheese, bucatini] }]);
  check("Bolognese + Bucatini (+5) + Extra cheese (+3) -> ok", priced.ok, code(priced));
  if (priced.ok) {
    const [l] = await linesOf(priced.orderId);
    check("...unitPrice = 9000 + 500 + 300 = 9800 (computed on the server)", l.unitPrice === 9800, String(l.unitPrice));
    check("...snapshots: default-language names, deltas, sortOrder = group position, live links",
      eq(l.choices, [
        { groupName: "Pasta", choiceName: "Bucatini", priceDelta: 500, sortOrder: 0, optionChoiceId: bucatini },
        { groupName: "Extras", choiceName: "Extra cheese", priceDelta: 300, sortOrder: 1, optionChoiceId: cheese },
      ]), JSON.stringify(l.choices));
  }
  const big = await order(a, [{ id: bolognese.id, quantity: 20, choiceIds: [spaghetti, truffle] }]);
  check("large delta: 9000 + 9,999,999 = 10,008,999 per unit, quantity 20", big.ok && (await linesOf(big.orderId))[0].unitPrice === 10_008_999);

  // Rejections.
  check("required group missing -> OPTION_REQUIRED", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [cheese] }])) === "OPTION_REQUIRED");
  check("no choices at all on a dish with a required group -> OPTION_REQUIRED", code(await order(a, [{ id: bolognese.id, quantity: 1 }])) === "OPTION_REQUIRED");
  check("a choice from ANOTHER DISH -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [spaghetti, large] }])) === "INVALID_ORDER");
  const foreignExists = (await prisma.optionChoice.count({ where: { id: foreign.bChoice, isAvailable: true, group: { menuItem: { restaurantId: { not: rid } } } } })) === 1;
  check("a choice from ANOTHER RESTAURANT (real, available there) -> INVALID_ORDER (same code, nothing revealed)",
    foreignExists && code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [spaghetti, foreign.bChoice] }])) === "INVALID_ORDER");
  check("an unknown choice id -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [spaghetti, "doesnotexist"] }])) === "INVALID_ORDER");
  check("two choices in one group -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [spaghetti, bucatini] }])) === "INVALID_ORDER");
  check("the same choice id twice -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [spaghetti, spaghetti] }])) === "INVALID_ORDER");
  check("choiceIds not an array -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: spaghetti }])) === "INVALID_ORDER");
  check("more than 3 choice ids -> INVALID_ORDER", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: ["a", "b", "c", "d"] }])) === "INVALID_ORDER");
  check("note not a string -> INVALID_ORDER", code(await order(a, [{ id: salad.id, quantity: 1, note: 42 }])) === "INVALID_ORDER");
  check("unavailable choice (Linguine) -> CHOICE_UNAVAILABLE", code(await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [linguine] }])) === "CHOICE_UNAVAILABLE");
  check("required group with NO available choice: dish rejected -> ITEMS_UNAVAILABLE", code(await order(a, [{ id: gnocchi.id, quantity: 1, choiceIds: [pesto] }])) === "ITEMS_UNAVAILABLE");
  check("...and without choices too -> ITEMS_UNAVAILABLE", code(await order(a, [{ id: gnocchi.id, quantity: 1 }])) === "ITEMS_UNAVAILABLE");

  // Notes.
  const exact = "n".repeat(200);
  const n200 = await order(a, [{ id: salad.id, quantity: 1, note: exact }]);
  check("note of exactly 200 characters -> stored unchanged", n200.ok && (await linesOf(n200.orderId))[0].note === exact);
  check("note of 201 characters -> NOTE_TOO_LONG", code(await order(a, [{ id: salad.id, quantity: 1, note: "n".repeat(201) }])) === "NOTE_TOO_LONG");
  // One character of every class: bidi embedding/override/isolate, bidi marks, zero-width,
  // C0 (including NUL, which Postgres text would refuse), DEL, C1, newlines and tabs.
  const dirty = await order(a, [{ id: salad.id, quantity: 1, note: "  ‪no‮ ⁦​sa‍lt⁩﻿\n\t‏ please\u0000\u0007\u007F\u009B " }]);
  const dirtyNote = dirty.ok ? (await linesOf(dirty.orderId))[0].note : null;
  check("note sanitized on the server, every character class: 'no salt please'", dirtyNote === "no salt please", JSON.stringify(dirtyNote));
  const blank = await order(a, [{ id: salad.id, quantity: 1, note: " ​ " }]);
  check("note of only invisible characters -> stored as null", blank.ok && (await linesOf(blank.orderId))[0].note === null);

  // Validation happens before any database call: spy on the first lookup placeOrder makes.
  const delegate = prisma.restaurant as unknown as { findUnique: (...args: unknown[]) => unknown };
  const original = delegate.findUnique;
  let lookups = 0;
  delegate.findUnique = (...args: unknown[]) => {
    lookups++;
    return original.apply(delegate, args);
  };
  try {
    const t = await freshTable(a.id);
    await placeOrder({ slug: a.slug, tableCode: t.code, items: [{ id: salad.id, quantity: 1 }] });
    const control = lookups === 1;
    check("spy control: a valid order reaches the database", control);
    lookups = 0;
    await placeOrder({ slug: a.slug, tableCode: t.code, items: [{ id: salad.id, quantity: 1, note: "n".repeat(201) }] });
    await placeOrder({ slug: a.slug, tableCode: t.code, items: [{ id: salad.id, quantity: 1, choiceIds: "x" as never }] });
    check("too-long note and malformed choiceIds are rejected before any database call", control && lookups === 0);
  } finally {
    delegate.findUnique = original;
  }

  // Merging.
  const merged = await order(a, [
    { id: bolognese.id, quantity: 1, choiceIds: [spaghetti, cheese], note: "no salt" },
    { id: bolognese.id, quantity: 2, choiceIds: [cheese, spaghetti], note: "  no   salt " },
    { id: bolognese.id, quantity: 1, choiceIds: [spaghetti, cheese], note: "extra hot" },
    { id: bolognese.id, quantity: 1, choiceIds: [spaghetti], note: "no salt" },
    { id: salad.id, quantity: 1 },
    { id: salad.id, quantity: 2, choiceIds: [] },
  ]);
  check("merging -> ok", merged.ok, code(merged));
  if (merged.ok) {
    const ls = await linesOf(merged.orderId);
    const summary = ls.map((l) => `${l.name.split(" ")[0]}|${l.choices.map((c) => c.choiceName).join("+")}|${l.note ?? ""}|${l.quantity}`).sort();
    check("same dish + same SET of choices + same normalized note merge; any difference stays a separate line",
      eq(summary, [
        "Bolognese|Spaghetti+Extra cheese|extra hot|1",
        "Bolognese|Spaghetti+Extra cheese|no salt|3",
        "Bolognese|Spaghetti|no salt|1",
        "Salad|||3",
      ]), summary.join(" ; "));
  }
  check("merged quantity over 20 -> INVALID_ORDER (per-line cap kept)",
    code(await order(a, [{ id: salad.id, quantity: 15, note: "a" }, { id: salad.id, quantity: 6, note: "a" }])) === "INVALID_ORDER");
  check("15 + 15 with different notes -> two lines, ok",
    code(await order(a, [{ id: salad.id, quantity: 15, note: "a" }, { id: salad.id, quantity: 15, note: "b" }])) === "ok");
  check("total over 60 across separate lines -> ORDER_TOO_LARGE (checked before the database)",
    code(await order(a, [1, 2, 3, 4].map((i) => ({ id: salad.id, quantity: 16, note: `n${i}` })))) === "ORDER_TOO_LARGE");

  // Logging: notes and choice names never reach a log line, even on a server error.
  const create = prisma.order as unknown as { create: (...args: unknown[]) => unknown };
  const realCreate = create.create;
  create.create = () => Promise.reject(Object.assign(new Error(`boom ${NOTE_PROBE} Bucatini`), { code: "P9999", meta: { note: NOTE_PROBE } }));
  let logged = "";
  try {
    const { result, logs } = await captureLogs(() => order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [bucatini], note: NOTE_PROBE }]));
    logged = logs;
    check("forced database failure -> SERVER_ERROR", code(result) === "SERVER_ERROR");
  } finally {
    create.create = realCreate;
  }
  check("...the log line has the error name and code only (no note, no choice name, no message)",
    logged.includes("placeOrder failed") && logged.includes("P9999") && !logged.includes(NOTE_PROBE) && !logged.includes("Bucatini"), logged);
  const ownerLog = await captureLogs(() => runAsOwner({ restaurant: { id: rid }, user: { id: "u" } }, async () => {
    throw Object.assign(new Error(`fail ${NOTE_PROBE}`), { code: "P2002" });
  }, () => {}, "menu option action"));
  check("owner action failure: SERVER_ERROR, log has name and code only",
    eq(ownerLog.result, { ok: false, error: "SERVER_ERROR" }) && ownerLog.logs.includes("P2002") && !ownerLog.logs.includes(NOTE_PROBE), ownerLog.logs);

  // A pending order with a note and choices for the HTTP board check.
  const forBoard = await order(a, [{ id: bolognese.id, quantity: 1, choiceIds: [bucatini], note: `${NOTE_PROBE} بدون ملح` }]);
  check("order for the board check -> ok", forBoard.ok, code(forBoard));

  return { bolognese, salad, gnocchi, pasta, extras, spaghetti, bucatini, cheese, truffle, boardOrderId: forBoard.ok ? forBoard.orderId : "" };
}

// ---- 5. Snapshots survive edits and deletions; stats -------------------------------------------------

async function testSnapshotsAndStats(a: Awaited<ReturnType<typeof makeRestaurant>>, o: Awaited<ReturnType<typeof testOrdering>>) {
  console.log("\n== Snapshots and stats");
  const rid = a.id;
  const snap = () => prisma.orderItemChoice.findMany({ where: { optionChoiceId: o.cheese }, select: { id: true } });
  const cheeseSnaps = (await snap()).map((s) => s.id);
  check("there are snapshots linked to Extra cheese", cheeseSnaps.length > 0);
  await updateChoice(rid, o.cheese, { name: "Renamed cheese", priceDelta: "4", translations: NONE });
  const renamed = await prisma.orderItemChoice.findMany({ where: { id: { in: cheeseSnaps } }, select: { choiceName: true, priceDelta: true } });
  check("editing the choice does NOT change old snapshots (name and price)", renamed.every((s) => s.choiceName === "Extra cheese" && s.priceDelta === 300));
  check("deleteChoice (Extra cheese) -> ok", err(await deleteChoice(rid, o.cheese)) === "ok");
  const kept = await prisma.orderItemChoice.findMany({ where: { id: { in: cheeseSnaps } }, select: { choiceName: true, groupName: true, priceDelta: true, optionChoiceId: true } });
  check("...its snapshots are kept with names and deltas, link set to NULL",
    kept.length === cheeseSnaps.length && kept.every((s) => s.choiceName === "Extra cheese" && s.groupName === "Extras" && s.priceDelta === 300 && s.optionChoiceId === null));

  // Stats: SALES = SUM(unitPrice x quantity), deltas included, no stats change needed.
  await prisma.order.updateMany({ where: { restaurantId: rid }, data: { status: "SERVED", statusChangedAt: new Date() } });
  const items = await prisma.orderItem.findMany({ where: { order: { restaurantId: rid } }, select: { unitPrice: true, quantity: true, menuItemId: true } });
  const expected = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  const range = resolveRange("today", await getLocalToday());
  const k = await getKpis(rid, range);
  check(`stats sales = SUM(unitPrice x quantity) including deltas (${expected})`, k.current.sales === expected, `${k.current.sales}`);
  const top = await getTopDishes(rid, range);
  const bolo = top.find((d) => d.name === o.bolognese.name);
  const boloExpected = items.filter((i) => i.menuItemId === o.bolognese.id).reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  check("top dishes: Bolognese sales include its option prices", bolo?.sales === boloExpected, `${bolo?.sales} vs ${boloExpected}`);
  await prisma.order.updateMany({ where: { id: o.boardOrderId }, data: { status: "PENDING", statusChangedAt: null } });

  // Deleting a dish cascades to its options; order snapshots stay.
  const boloSnaps = await prisma.orderItemChoice.count({ where: { orderItem: { menuItemId: o.bolognese.id } } });
  const doomed = await makeDish(a, `Doomed ${suffix}`, 1000);
  const dg = idOf(await addGroup(rid, doomed.id, { name: "G", required: true, translations: { fr: "G fr" }, firstChoice: { name: "C", priceDelta: "", translations: { ar: "ج" } } }));
  const dc = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: dg }, select: { id: true } })).id;
  const placed = await order(a, [{ id: doomed.id, quantity: 1, choiceIds: [dc] }]);
  await prisma.menuItem.delete({ where: { id: doomed.id } });
  check("deleting a dish removes its groups, choices and translations (cascade)",
    (await prisma.optionGroup.count({ where: { id: dg } })) === 0 && (await prisma.optionChoice.count({ where: { id: dc } })) === 0 &&
    (await prisma.optionGroupTranslation.count({ where: { groupId: dg } })) === 0 && (await prisma.optionChoiceTranslation.count({ where: { choiceId: dc } })) === 0);
  const doomedLines = placed.ok ? await linesOf(placed.orderId) : [];
  check("...but the order line and its snapshot survive (names kept, links NULL)",
    doomedLines.length === 1 && eq(doomedLines[0].choices.map((c) => [c.groupName, c.choiceName, c.optionChoiceId]), [["G", "C", null]]));
  check("...other dishes' snapshots untouched", (await prisma.orderItemChoice.count({ where: { orderItem: { menuItemId: o.bolognese.id } } })) === boloSnaps);
}

// ---- 6. Database CHECK constraints, RLS and grants -------------------------------------------------

async function testDatabase(groupId: string) {
  console.log("\n== Database: CHECK constraints, RLS, grants");
  const rejects = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "accepted";
    } catch (e) {
      const x = e as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } }; message?: string };
      return /23514|check constraint/i.test(`${x.code} ${JSON.stringify(x.meta ?? {})} ${x.message}`) ? "check" : `other: ${x.message?.slice(0, 80)}`;
    }
  };
  const id = (n: string) => `opt-test-${suffix}-${n}`;
  const insertChoice = (n: string, delta: number) =>
    prisma.$executeRaw`INSERT INTO "OptionChoice" ("id","name","priceDelta","groupId") VALUES (${id(n)}, 'raw', ${delta}, ${groupId})`;
  check("direct SQL insert of OptionChoice priceDelta -1 -> rejected by the CHECK constraint", (await rejects(() => insertChoice("neg", -1))) === "check");
  check("direct SQL insert of OptionChoice priceDelta 10,000,000 -> rejected by the CHECK constraint", (await rejects(() => insertChoice("big", 10_000_000))) === "check");
  check("direct SQL insert of OptionChoice priceDelta 9,999,999 -> accepted (boundary)", (await rejects(() => insertChoice("max", 9_999_999))) === "accepted");
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order: { restaurantId: { in: restaurantIds } } }, select: { id: true } });
  check("direct SQL insert of OrderItemChoice priceDelta -1 -> rejected by the CHECK constraint",
    (await rejects(() => prisma.$executeRaw`INSERT INTO "OrderItemChoice" ("id","groupName","choiceName","priceDelta","orderItemId") VALUES (${id("snap")}, 'g', 'c', -1, ${item.id})`)) === "check");
  await prisma.$executeRaw`DELETE FROM "OptionChoice" WHERE "id" IN (${id("neg")}, ${id("big")}, ${id("max")})`;
  await prisma.$executeRaw`DELETE FROM "OrderItemChoice" WHERE "id" = ${id("snap")}`;
  check("...raw test rows cleaned up", (await prisma.optionChoice.count({ where: { id: { startsWith: `opt-test-${suffix}` } } })) === 0);

  const T = ["OptionGroup", "OptionChoice", "OptionGroupTranslation", "OptionChoiceTranslation", "OrderItemChoice"];
  const rls = await prisma.$queryRaw<{ relname: string; relrowsecurity: boolean }[]>`
    SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY(${T}) AND relkind = 'r'`;
  check("RLS enabled on all five new tables", rls.length === 5 && rls.every((r) => r.relrowsecurity), JSON.stringify(rls));
  const grants = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND table_name = ANY(${T}) AND grantee IN ('anon', 'authenticated')`;
  check("no grants to anon or authenticated on the five tables", grants[0].n === 0);
  const checks = await prisma.$queryRaw<{ conname: string }[]>`
    SELECT conname FROM pg_constraint WHERE contype = 'c' AND conname IN ('OptionChoice_priceDelta_range', 'OrderItemChoice_priceDelta_nonnegative')`;
  check("both CHECK constraints exist", checks.length === 2);
}

// ---- 7. Authorization ------------------------------------------------------------------------------

async function testAuthorization(a: { id: string }, dishId: string, owner: { id: string }) {
  console.log("\n== Authorization (owner wrappers)");
  const ctx = (status: string, role?: string) => ({ status, role, restaurant: { id: a.id }, user: { id: owner.id } });
  for (const [label, staff] of [["anonymous", { status: "anonymous" }], ["not a member", { status: "forbidden" }], ["KITCHEN", ctx("ok", "KITCHEN")], ["WAITER", ctx("ok", "WAITER")]] as const) {
    const before = await prisma.optionGroup.count({ where: { menuItemId: dishId } });
    let called = false;
    const r = await runAsOwner(ownerFrom(staff as { status: string }) as never, async ({ restaurantId }) => {
      called = true;
      return addGroup(restaurantId, dishId, { name: `Auth ${label}`, required: true, firstChoice: { name: "x", priceDelta: "" } });
    });
    check(`${label}: NOT_ALLOWED, the core is never called, nothing created`,
      eq(r, { ok: false, error: "NOT_ALLOWED" }) && !called && (await prisma.optionGroup.count({ where: { menuItemId: dishId } })) === before);
  }
  // Source-text check (intentional, see HANDOFF.md): every action starts with the owner check.
  const src = readFileSync("lib/menu-options.ts", "utf8");
  const actions = [...src.matchAll(/export async function (\w+)\([^)]*\)\s*\{([\s\S]*?)\n\}/g)];
  check(`lib/menu-options.ts is "use server" and all ${actions.length} actions go through runAsOwner(await getOwnerContextForWrite(slug), ...)`,
    src.startsWith('"use server";') && actions.length === 9 && actions.every((m) => m[2].includes("runAsOwner(await getOwnerContextForWrite(slug)")),
    actions.map((m) => m[1]).join(","));
  const core = readFileSync("lib/menu-options-core.ts", "utf8");
  check("lib/menu-options-core.ts is not a server-action module (no directive line)", !/^\s*["']use server["'];?\s*$/m.test(core));
  // No log line may print an error object, form data or user text.
  const logLines = ["lib/place-order.ts", "lib/menu-options.ts", "lib/menu-options-core.ts", "lib/inventory-run.ts"]
    .flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => /console\.(log|warn|error|info)\(/.test(l)).map((l) => `${f}: ${l.trim()}`));
  check("logging: every console call in these files logs only fixed text, slug/table number, or { name, code }",
    logLines.every((l) => !/console\.\w+\([^)]*,\s*(error|e|formData|input|note|line)\s*\)/.test(l) && !/note|choiceName|formData/.test(l.replace(/^[^:]+: /, ""))), logLines.join(" | "));
}

// ---- 8. Pages over HTTP (only with BASE_URL) ------------------------------------------------------

async function testHttp(a: { id: string; slug: string; name: string }, owner: { email: string; password: string }, o: Awaited<ReturnType<typeof testOrdering>>) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  pages over HTTP (set BASE_URL to a running server, for example a local `next start`)");
    return;
  }
  console.log(`\n== Pages over HTTP (${base})`);
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const kitchen = await makeUser("KITCHEN");
  const waiter = await makeUser("WAITER");
  await prisma.membership.createMany({ data: [{ userId: kitchen.id, restaurantId: a.id, role: "KITCHEN" }, { userId: waiter.id, restaurantId: a.id, role: "WAITER" }] });
  const cookies: Record<string, string> = {};
  for (const [i, [role, u]] of ([["OWNER", owner], ["KITCHEN", kitchen], ["WAITER", waiter]] as const).entries()) {
    const res = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${70 + i}` },
      body: JSON.stringify({ email: u.email, password: u.password }),
    });
    cookies[role] = (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in`, res.status === 200 && cookies[role].length > 0, `status ${res.status}`);
  }
  const get = async (path: string, cookie?: string) => {
    const res = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: res.status, body: await res.text() };
  };
  const t = await freshTable(a.id);
  const en = await get(`/en/r/${a.slug}/t/${t.code}`);
  const fr = await get(`/fr/r/${a.slug}/t/${t.code}`);
  const ar = await get(`/ar/r/${a.slug}/t/${t.code}`);
  check("public menu (en): 200 with the Bolognese and its option names", en.status === 200 && en.body.includes(o.bolognese.name) && en.body.includes("Bucatini"));
  check("public menu never contains the recipe probe (en, fr, ar)", [en, fr, ar].every((p) => !p.body.includes(RECIPE_PROBE)));
  check("public menu never contains a customer's note", [en, fr, ar].every((p) => !p.body.includes(NOTE_PROBE)));
  check("translation used where it exists (fr: 'Pâtes', 'Spaghettis')", fr.body.includes("Pâtes") && fr.body.includes("Spaghettis"));
  check("fallback to the default name where it does not (ar: 'Pasta', 'Spaghetti')", ar.body.includes("Pasta") && ar.body.includes("Spaghetti") && !ar.body.includes("Pâtes"));
  // (Not the word "recipeNotes": the root layout sends every message namespace, so the editor's
  // LABEL key is in every page. The recipe probe above is the data check.)
  check("public menu never contains snapshot data (no optionChoiceId field)", !en.body.includes("optionChoiceId"));
  check("a dish blocked by a required group without choices is shown as unavailable", en.body.includes(o.gnocchi.name) && en.body.includes("Unavailable right now"));

  const board = { k: await get(`/en/kitchen/${a.slug}`, cookies.KITCHEN), w: await get(`/en/kitchen/${a.slug}`, cookies.WAITER) };
  check("kitchen board (KITCHEN) shows the note and the chosen option", board.k.status === 200 && board.k.body.includes(NOTE_PROBE) && board.k.body.includes("Pasta: Bucatini"));
  check("kitchen board: the note is rendered as text with dir=\"auto\"", /<span dir="auto">[^<]*noteprobe/.test(board.k.body));
  check("kitchen board (KITCHEN) still has the recipe expander (behavior preserved)", board.k.body.includes(RECIPE_PROBE));
  check("kitchen board (WAITER) shows the note but never the recipe", board.w.body.includes(NOTE_PROBE) && !board.w.body.includes(RECIPE_PROBE));
  const editor = await get(`/en/kitchen/${a.slug}/menu`, cookies.OWNER);
  check("owner menu editor shows the Options section with groups", editor.status === 200 && editor.body.includes("Add an option group") && editor.body.includes("Extras"));
  const notOwner = await get(`/en/kitchen/${a.slug}/menu`, cookies.KITCHEN);
  // Data marker (the dish's unique name), not a label: every page carries all message labels.
  check("KITCHEN cannot open the menu editor (streamed 404, no menu data)", /NEXT_HTTP_ERROR_FALLBACK;404/.test(notOwner.body) && !notOwner.body.includes(`Limits dish ${suffix}`));
}

// ---- Cleanup with proof --------------------------------------------------------------------------

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: userEmails } }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  const dishes = (await prisma.menuItem.findMany({ where: { restaurantId: { in: restaurantIds } }, select: { id: true } })).map((d) => d.id);
  const groups = (await prisma.optionGroup.findMany({ where: { menuItemId: { in: dishes } }, select: { id: true } })).map((g) => g.id);
  const choices = (await prisma.optionChoice.findMany({ where: { groupId: { in: groups } }, select: { id: true } })).map((c) => c.id);
  const lines = (await prisma.orderItem.findMany({ where: { order: { restaurantId: { in: restaurantIds } } }, select: { id: true } })).map((l) => l.id);

  await prisma.orderItem.deleteMany({ where: { order: { restaurantId: { in: restaurantIds } } } }); // snapshots cascade
  await prisma.order.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.diningTable.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.menuItem.deleteMany({ where: { restaurantId: { in: restaurantIds } } }); // options cascade
  await prisma.category.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.membership.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: userEmails } } });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });

  const left = {
    restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "opt-test-" } } }),
    dishes: await prisma.menuItem.count({ where: { id: { in: dishes } } }),
    optionGroups: await prisma.optionGroup.count({ where: { id: { in: groups } } }),
    optionChoices: await prisma.optionChoice.count({ where: { OR: [{ id: { in: choices } }, { id: { startsWith: "opt-test-" } }] } }),
    groupTranslations: await prisma.optionGroupTranslation.count({ where: { groupId: { in: groups } } }),
    choiceTranslations: await prisma.optionChoiceTranslation.count({ where: { choiceId: { in: choices } } }),
    orderItems: await prisma.orderItem.count({ where: { id: { in: lines } } }),
    snapshots: await prisma.orderItemChoice.count({ where: { OR: [{ orderItemId: { in: lines } }, { id: { startsWith: "opt-test-" } }] } }),
    users: await prisma.user.count({ where: { email: { startsWith: "opt-", endsWith: "@example.invalid" } } }),
    sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
    rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: TEST_IP_PREFIX } } }),
  };
  console.log("\nRows left by the test:", left);
  if (Object.values(left).some((n) => n !== 0)) {
    failures++;
    console.log("FAIL  cleanup left rows behind");
  }
}

async function main() {
  try {
    startStep("testPure");
    testPure();
    const a = await makeRestaurant("a");
    const b = await makeRestaurant("b");
    const owner = await makeUser("OWNER");
    await prisma.membership.create({ data: { userId: owner.id, restaurantId: a.id, role: "OWNER" } });
    startStep("testCrud");
    const crud = await testCrud(a);
    startStep("testCrossTenant");
    const foreign = await testCrossTenant(a, b);
    startStep("testOrdering");
    const o = await testOrdering(a, foreign);
    startStep("testSnapshotsAndStats");
    await testSnapshotsAndStats(a, o);
    startStep("testDatabase");
    await testDatabase(crud.groupId);
    startStep("testAuthorization");
    await testAuthorization(a, crud.dishId, owner);
    startStep("testHttp");
    await testHttp(a, owner, o);
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await cleanup();
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(failures === 0 ? `\nAll ${checks} option checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
