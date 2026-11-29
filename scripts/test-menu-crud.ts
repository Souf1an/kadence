// Menu categories and dishes (lib/menu-categories.ts, lib/menu-items.ts) through the REAL server actions,
// over HTTP as no-JavaScript form posts (scripts/action-form.ts), plus parsePrice (lib/price.ts) directly.
// These actions live in "use server" files and need a request, so the action part needs a server. They are
// called on the JavaScript path (Next-Action header, React-encoded arguments), as a browser does:
//   npx tsx scripts/with-server.ts scripts/test-menu-crud.ts      (needs a build)
//   npx tsx --env-file=.env scripts/test-menu-crud.ts             parsePrice only
// Every action is also tried by the owner of ANOTHER restaurant, by a KITCHEN member, anonymously, and by
// owner A against restaurant B's ids: B (and A, for the refused ones) must stay unchanged.
// Throwaway data: restaurants menu-test-{a,b}-<hex>, users menu-<role>-<hex>@example.invalid; cleanup in
// `finally` with proof of zero leftover rows (scripts/find-test-leftovers.ts knows these shapes).
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { parsePrice } from "../lib/price";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { countLeft, purgeTestData } from "./test-cleanup";
import { reportFailure, startStep } from "./test-report";
import { callAction, getPage, renderedActions, replyHas, signIn, type RenderedAction } from "./action-form";

const BASE = process.env.BASE_URL;
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const userIds: string[] = [];
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
// The action's own return value, as it comes back on the JavaScript path.
const said = (r: { text: string }, code: string) => replyHas(r.text, `"error":"${code}"`);
let ipN = 140;
const nextIp = () => `203.0.113.${ipN++}`;

function testParsePrice() {
  console.log("\n== parsePrice (integer centimes)");
  const cases: [string, number | null][] = [
    ["70", 7000], ["70.5", 7050], ["70,50", 7050], [" 70.05 ", 7005], ["٧٠", 7000], ["٧٠٫٥", 7050], ["99999.99", 9999999], ["0.01", 1],
    ["0", null], ["0.00", null], ["-5", null], ["100000", null], ["1.234", null], ["1.", null], [".5", null], ["abc", null], ["", null], ["1e3", null], ["7 0", null],
  ];
  for (const [input, want] of cases) check(`parsePrice(${JSON.stringify(input)}) -> ${want}`, parsePrice(input) === want, String(parsePrice(input)));
}

async function makeUser(role: string) {
  const email = `menu-${role}-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  const r = await auth.api.signUpEmail({ body: { name: `Menu ${role}`, email, password } });
  userIds.push(r.user.id);
  return { id: r.user.id, email, password };
}

// Snapshot of a restaurant's whole menu (for "unchanged" checks).
const menuOf = async (restaurantId: string) => JSON.stringify({
  categories: await prisma.category.findMany({ where: { restaurantId }, orderBy: { id: "asc" }, include: { translations: { orderBy: { locale: "asc" } } } }),
  dishes: await prisma.menuItem.findMany({ where: { restaurantId }, orderBy: { id: "asc" }, include: { translations: { orderBy: { locale: "asc" } } } }),
});

async function testActions() {
  const base = BASE!;
  startStep("setup");
  const a = await prisma.restaurant.create({ data: { name: `Menu A ${suffix}`, slug: `menu-test-a-${suffix}` } });
  const b = await prisma.restaurant.create({ data: { name: `Menu B ${suffix}`, slug: `menu-test-b-${suffix}` } });
  restaurantIds.push(a.id, b.id);
  const owner = await makeUser("owner");
  const ownerB = await makeUser("ownerb");
  const kitchen = await makeUser("kitchen");
  await prisma.membership.createMany({ data: [
    { userId: owner.id, restaurantId: a.id, role: "OWNER" },
    { userId: ownerB.id, restaurantId: b.id, role: "OWNER" },
    { userId: kitchen.id, restaurantId: a.id, role: "KITCHEN" },
  ] });
  // Restaurant B's own menu (written directly): the target of the cross-tenant attempts.
  const bCat = await prisma.category.create({ data: { name: "B mains", restaurantId: b.id } });
  const bDish = await prisma.menuItem.create({ data: { name: "B dish", price: 1000, restaurantId: b.id, categoryId: bCat.id } });
  const bEmpty = await prisma.category.create({ data: { name: "B empty", restaurantId: b.id } });
  const bBefore = await menuOf(b.id);

  const cookie = { owner: await signIn(base, ORIGIN, owner.email, owner.password, nextIp()), ownerB: await signIn(base, ORIGIN, ownerB.email, ownerB.password, nextIp()), kitchen: await signIn(base, ORIGIN, kitchen.email, kitchen.password, nextIp()) };
  const path = `/en/kitchen/${a.slug}/menu`;
  const actions = async () => renderedActions((await getPage(base, path, cookie.owner)).html);
  // `who`: a cookie, or null for ANONYMOUS (explicit: a default parameter would turn undefined into the owner).
  const run = (act: RenderedAction, bound: unknown[], fields: Record<string, string> = {}, who: string | null = cookie.owner) =>
    callAction({ base, path, cookie: who ?? undefined, id: act.id, bound, fields });

  // ---- categories --------------------------------------------------------------------------------
  console.log("\n== Categories");
  startStep("categories");
  let list = await actions();
  const addCat = list.find((x) => x.fields.includes("tr_en") && x.bound[1] === null);
  check("the menu page renders the Add category form", Boolean(addCat));
  if (!addCat) return;
  const catFields = (name: string, tr: Partial<Record<"en" | "fr" | "ar", string>> = {}) => ({ name, tr_en: tr.en ?? "", tr_fr: tr.fr ?? "", tr_ar: tr.ar ?? "" });
  await run(addCat, addCat.bound, catFields("Mains", { fr: "Plats", ar: "أطباق" }));
  const mains = await prisma.category.findFirst({ where: { restaurantId: a.id, name: "Mains" }, include: { translations: true } });
  check("create a category with fr and ar translations (blank en = no row)",
    Boolean(mains) && mains!.translations.length === 2 && mains!.translations.some((t) => t.locale === "fr" && t.name === "Plats") && !mains!.translations.some((t) => t.locale === "en"));
  await run(addCat, addCat.bound, catFields("Drinks"));
  const drinks = await prisma.category.findFirst({ where: { restaurantId: a.id, name: "Drinks" } });
  check("a second category goes after the first", Boolean(drinks) && drinks!.sortOrder > mains!.sortOrder);
  for (const [label, fields, code] of [
    ["the same name again", catFields("Mains"), "NAME_TAKEN"],
    ["a blank name", catFields("   "), "NAME_EMPTY"],
    ["an 81-character name", catFields("x".repeat(81)), "NAME_TOO_LONG"],
    ["an 81-character translation", catFields("Desserts", { ar: "y".repeat(81) }), "NAME_TOO_LONG"],
  ] as [string, Record<string, string>, string][]) {
    const before = await prisma.category.count({ where: { restaurantId: a.id } });
    const r = await run(addCat, addCat.bound, fields);
    check(`category with ${label} -> ${code} shown, nothing created`, said(r, code) && (await prisma.category.count({ where: { restaurantId: a.id } })) === before, String(r.status));
  }
  check("80 characters is accepted (the limit itself)", (await run(addCat, addCat.bound, catFields("z".repeat(80)))).status === 200 && (await prisma.category.count({ where: { restaurantId: a.id, name: "z".repeat(80) } })) === 1);
  list = await actions();
  const editMains = list.find((x) => x.fields.includes("tr_en") && x.bound[1] === mains!.id)!;
  await run(editMains, editMains.bound, catFields("Main dishes", { ar: "الأطباق الرئيسية" }));
  const renamed = await prisma.category.findUnique({ where: { id: mains!.id }, include: { translations: true } });
  check("rename: new name; a now-blank fr translation is DELETED; ar updated",
    renamed?.name === "Main dishes" && !renamed.translations.some((t) => t.locale === "fr") && renamed.translations.find((t) => t.locale === "ar")?.name === "الأطباق الرئيسية");
  const rTaken = await run(editMains, editMains.bound, catFields("Drinks"));
  check("rename to another category's name -> NAME_TAKEN", said(rTaken, "NAME_TAKEN") && (await prisma.category.findUnique({ where: { id: mains!.id } }))?.name === "Main dishes");
  const rForeign = await run(editMains, [a.slug, bCat.id, null], catFields("Hijacked"));
  check("owner A edits restaurant B's category id -> NOT_FOUND, B unchanged", said(rForeign, "NOT_FOUND") && (await menuOf(b.id)) === bBefore);

  // ---- dishes -------------------------------------------------------------------------------------
  console.log("\n== Dishes");
  startStep("dishes");
  list = await actions();
  const addDish = list.find((x) => x.fields.includes("price") && x.bound[1] === null);
  check("the menu page renders the Add dish form", Boolean(addDish));
  if (!addDish) return;
  const dish = (name: string, price: string, extra: Record<string, string> = {}) =>
    ({ name, price, categoryId: mains!.id, isAvailable: "on", description: "", recipeNotes: "", tr_name_en: "", tr_name_fr: "", tr_name_ar: "", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "", ...extra });
  await run(addDish, addDish.bound, dish("Couscous", "70", { tr_name_fr: "Couscous royal", tr_desc_fr: "Avec légumes" }));
  const couscous = await prisma.menuItem.findFirst({ where: { restaurantId: a.id, name: "Couscous" }, include: { translations: true } });
  check("create a dish: price \"70\" -> 7000 centimes, fr translation stored", couscous?.price === 7000 && couscous.translations.length === 1 && couscous.translations[0].name === "Couscous royal");
  for (const [input, want] of [["70,50", 7050], ["٧٠٫٥", 7050], ["0.01", 1]] as [string, number][]) {
    const name = `Price ${input}`;
    await run(addDish, addDish.bound, dish(name, input));
    check(`price "${input}" through the action -> ${want}`, (await prisma.menuItem.findFirst({ where: { restaurantId: a.id, name } }))?.price === want);
  }
  for (const [label, fields, code] of [
    ["price 0", dish("Bad 1", "0"), "PRICE_INVALID"],
    ["price -5", dish("Bad 2", "-5"), "PRICE_INVALID"],
    ["price 100000", dish("Bad 3", "100000"), "PRICE_INVALID"],
    ["price 1.234", dish("Bad 4", "1.234"), "PRICE_INVALID"],
    ["the same name", dish("Couscous", "10"), "NAME_TAKEN"],
    ["a blank name", dish(" ", "10"), "NAME_EMPTY"],
    ["an 81-character name", dish("n".repeat(81), "10"), "NAME_TOO_LONG"],
    ["a 501-character description", dish("Bad 5", "10", { description: "d".repeat(501) }), "DESCRIPTION_TOO_LONG"],
    ["4001 characters of recipe notes", dish("Bad 6", "10", { recipeNotes: "r".repeat(4001) }), "RECIPE_TOO_LONG"],
    ["a translated description without a translated name", dish("Bad 7", "10", { tr_desc_ar: "وصف" }), "TRANSLATION_NAME_REQUIRED"],
    ["restaurant B's category", dish("Bad 8", "10", { categoryId: bCat.id }), "CATEGORY_INVALID"],
  ] as [string, Record<string, string>, string][]) {
    const before = await prisma.menuItem.count({ where: { restaurantId: a.id } });
    const r = await run(addDish, addDish.bound, fields);
    check(`dish with ${label} -> ${code} shown, nothing created`, said(r, code) && (await prisma.menuItem.count({ where: { restaurantId: a.id } })) === before, String(r.status));
  }
  check("...and B's menu is unchanged after all of that", (await menuOf(b.id)) === bBefore);
  list = await actions();
  const editCous = list.find((x) => x.fields.includes("price") && x.bound[1] === couscous!.id)!;
  await run(editCous, editCous.bound, dish("Couscous", "75", { tr_name_fr: "", tr_desc_fr: "" }));
  const edited = await prisma.menuItem.findUnique({ where: { id: couscous!.id }, include: { translations: true } });
  check("edit: price 75 -> 7500; a now-blank fr translation is DELETED", edited?.price === 7500 && edited.translations.length === 0);
  const editForeign = await run(editCous, [a.slug, bDish.id, null], dish("Hijacked", "1"));
  check("owner A edits restaurant B's dish id -> NOT_FOUND, B unchanged", said(editForeign, "NOT_FOUND") && (await menuOf(b.id)) === bBefore);

  // ---- availability, reorder ---------------------------------------------------------------------
  console.log("\n== Availability and order");
  startStep("availability and order");
  list = await actions();
  const avail = list.find((x) => x.bound[1] === couscous!.id && x.bound[2] === false);
  check("a \"sold out\" form is rendered for the dish", Boolean(avail));
  if (!avail) return;
  await run(avail, avail.bound);
  check("mark sold out -> isAvailable false", (await prisma.menuItem.findUnique({ where: { id: couscous!.id } }))?.isAvailable === false);
  await run(avail, [a.slug, couscous!.id, true]);
  check("mark available again -> true", (await prisma.menuItem.findUnique({ where: { id: couscous!.id } }))?.isAvailable === true);
  await run(avail, [a.slug, bDish.id, false]);
  check("owner A toggles restaurant B's dish -> B unchanged", (await menuOf(b.id)) === bBefore);

  const inMains = async () => (await prisma.menuItem.findMany({ where: { categoryId: mains!.id }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true } })).map((x) => x.id);
  const orderBefore = await inMains();
  list = await actions();
  const lastId = orderBefore[orderBefore.length - 1];
  const moveDishUp = list.find((x) => x.bound[1] === lastId && x.bound[2] === "up");
  check("a Move up form is rendered for the last dish", Boolean(moveDishUp));
  if (!moveDishUp) return;
  await run(moveDishUp, moveDishUp.bound);
  const orderAfter = await inMains();
  check("move the last dish up -> it swaps with the one before it",
    orderAfter[orderAfter.length - 2] === lastId && orderAfter[orderAfter.length - 1] === orderBefore[orderBefore.length - 2], JSON.stringify([orderBefore, orderAfter]));
  await run(moveDishUp, [a.slug, orderAfter[0], "up"]);
  check("move the FIRST dish up -> nothing changes", JSON.stringify(await inMains()) === JSON.stringify(orderAfter));
  await run(moveDishUp, [a.slug, bDish.id, "up"]);
  check("owner A moves restaurant B's dish -> B unchanged", (await menuOf(b.id)) === bBefore);
  const cats = async () => (await prisma.category.findMany({ where: { restaurantId: a.id }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true } })).map((x) => x.id);
  const cBefore = await cats();
  const moveCatDown = list.find((x) => x.bound[1] === mains!.id && x.bound[2] === "down");
  check("a Move down form is rendered for the first category", Boolean(moveCatDown));
  if (!moveCatDown) return;
  await run(moveCatDown, moveCatDown.bound);
  const cAfter = await cats();
  check("move the first category down -> it swaps with the second", cAfter[1] === mains!.id && cAfter[0] === cBefore[1], JSON.stringify([cBefore, cAfter]));

  // ---- deletes --------------------------------------------------------------------------------------
  console.log("\n== Deletes");
  startStep("deletes");
  list = await actions();
  const delDish = list.find((x) => /Delete/.test(x.label) && x.bound[1] === couscous!.id);
  const delCat = list.find((x) => /Delete/.test(x.label) && x.bound[1] === drinks!.id);
  check("Delete forms are rendered for a dish and for the EMPTY category", Boolean(delDish) && Boolean(delCat));
  check("...and NOT for the category that has dishes", !list.some((x) => /Delete/.test(x.label) && x.bound[1] === mains!.id));
  if (!delDish || !delCat) return;
  await run(delCat, [a.slug, mains!.id]);
  check("delete a NON-empty category (forged ids) -> refused, it and its dishes stay",
    (await prisma.category.count({ where: { id: mains!.id } })) === 1 && (await prisma.menuItem.count({ where: { categoryId: mains!.id } })) === orderAfter.length);
  await run(delCat, [a.slug, bEmpty.id]);
  check("owner A deletes restaurant B's EMPTY category -> B unchanged", (await menuOf(b.id)) === bBefore);
  await run(delCat, delCat.bound);
  check("delete the empty category -> gone", (await prisma.category.count({ where: { id: drinks!.id } })) === 0);
  // A dish with an order: deleting it keeps the order line's copied name and price.
  const table = await prisma.diningTable.create({ data: { restaurantId: a.id, number: 1, code: generateTableCode() } });
  const order = await placeOrder({ slug: a.slug, tableCode: table.code, items: [{ id: couscous!.id, quantity: 2 }] });
  check("an order for the dish is placed", order.ok);
  await run(delDish, [a.slug, bDish.id]);
  check("owner A deletes restaurant B's dish -> B unchanged", (await menuOf(b.id)) === bBefore);
  await run(delDish, delDish.bound);
  const line = order.ok ? await prisma.orderItem.findFirst({ where: { orderId: order.orderId } }) : null;
  check("delete the dish -> gone", (await prisma.menuItem.count({ where: { id: couscous!.id } })) === 0);
  check("...and the order line keeps its copied name and price (link cleared)", line?.name === "Couscous" && line.unitPrice === 7500 && line.quantity === 2 && line.menuItemId === null, JSON.stringify(line));

  // An EDIT racing a DELETE of the same record: the edit's existence check can pass just before the delete
  // commits, and the update then finds nothing (Prisma P2025). That must be NOT_FOUND, never SERVER_ERROR.
  console.log("\n== Edit racing a delete (P2025 -> NOT_FOUND)");
  startStep("edit vs delete");
  const replyOf = (t: string) => (/"ok":true/.test(t) ? "ok" : /"error":"([A-Z_]+)"/.exec(t)?.[1] ?? "?");
  const dishCodes: string[] = [];
  const catCodes: string[] = [];
  for (let i = 0; i < 8; i++) {
    const d = await prisma.menuItem.create({ data: { restaurantId: a.id, categoryId: mains!.id, name: `Race ${i}`, price: 1000 }, select: { id: true } });
    const [edit] = await Promise.all([
      run(editCous, [a.slug, d.id, null], dish(`Race ${i}`, "11")),
      run(delDish, [a.slug, d.id]),
    ]);
    dishCodes.push(replyOf(edit.text));
    const c = await prisma.category.create({ data: { restaurantId: a.id, name: `Race cat ${i}`, sortOrder: 50 + i }, select: { id: true } });
    const [cedit] = await Promise.all([
      run(editMains, [a.slug, c.id, null], catFields(`Race cat ${i}`, { en: "Race" })),
      run(delCat, [a.slug, c.id]),
    ]);
    catCodes.push(replyOf(cedit.text));
  }
  check(`8 dish edits racing deletes: each ok or NOT_FOUND, never SERVER_ERROR (${dishCodes.join(",")})`, dishCodes.every((x) => x === "ok" || x === "NOT_FOUND"));
  check(`8 category edits racing deletes: each ok or NOT_FOUND, never SERVER_ERROR (${catCodes.join(",")})`, catCodes.every((x) => x === "ok" || x === "NOT_FOUND"));

  // ---- everyone else: every action refused, A and B unchanged -----------------------------------
  console.log("\n== Refusals: another restaurant's owner, a kitchen member, anonymous");
  startStep("refusals");
  list = await actions();
  const anyDish = (await prisma.menuItem.findFirst({ where: { restaurantId: a.id } }))!;
  const samples: [string, RenderedAction | undefined, unknown[], Record<string, string>][] = [
    ["saveCategory (create)", addCat, addCat.bound, catFields("Intruder")],
    ["saveCategory (rename)", list.find((x) => x.fields.includes("tr_en") && x.bound[1] === mains!.id), [a.slug, mains!.id, null], catFields("Intruder")],
    ["saveDish (create)", addDish, addDish.bound, dish("Intruder", "1")],
    ["setAvailability", avail, [a.slug, anyDish.id, false], {}],
    ["moveItem", moveDishUp, [a.slug, anyDish.id, "down"], {}],
    ["moveCategory", moveCatDown, [a.slug, mains!.id, "up"], {}],
    ["deleteItem", delDish, [a.slug, anyDish.id], {}],
  ];
  for (const [who, c] of [["owner of restaurant B", cookie.ownerB], ["a KITCHEN member of A", cookie.kitchen], ["anonymous", null]] as [string, string | null][]) {
    const aBefore = await menuOf(a.id);
    for (const [name, act, bound, fields] of samples) {
      if (!act) { check(`${name}: form found`, false); continue; }
      await run(act, bound, fields, c);
    }
    check(`${who}: all 7 actions refused, A's menu unchanged`, (await menuOf(a.id)) === aBefore);
  }
  // Owner B using B's own slug with A's ids: the gate passes for B, the ids are A's: nothing changes.
  const aBefore = await menuOf(a.id);
  for (const [name, act, bound, fields] of samples) {
    if (!act) continue;
    const forged = [b.slug, ...bound.slice(1)];
    await run(act, forged, fields, cookie.ownerB);
    void name;
  }
  check("owner B with B's slug and A's ids: A unchanged", (await menuOf(a.id)) === aBefore);
  check("restaurant B's own menu: only B's owner's own create attempts could add rows, none touch A",
    (await prisma.menuItem.count({ where: { restaurantId: b.id, name: "B dish" } })) === 1);
}

async function main() {
  let cleanupFailed = false;
  try {
    startStep("parsePrice");
    testParsePrice();
    if (BASE) {
      await testActions();
    } else {
      console.log("\nINFO  BASE_URL not set: the action part needs a server (scripts/with-server.ts after a build)");
    }
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = await countLeft(prisma, restaurantIds, userIds);
      const total = Object.values(left).reduce((x, y) => x + y, 0) + (await prisma.category.count({ where: { restaurantId: { in: restaurantIds } } }));
      console.log(`\nCleanup: ${restaurantIds.length} restaurants, ${userIds.length} users; leftover rows ${total}`);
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
