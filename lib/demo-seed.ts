// Demo reset (step 17a): rebuilds the demo restaurant "Café Atlas" from scratch, deterministically.
// Not "use server": called by scripts/seed-demo.ts and the cron route app/api/demo-reset.
//
// ONE interactive transaction:
// 1. pg_try_advisory_xact_lock: if another reset is running, return "already-running".
// 2. set_config('kadence.skip_order_ping', 'on', true): TRANSACTION-local flag read by the realtime
//    trigger function (migration 20261125230000), so the bulk-inserted orders send no ping. No
//    table lock (DISABLE TRIGGER is never used); every other transaction still pings.
// 3. Lock the demo Restaurant row (FOR UPDATE). Inserting an order needs a KEY SHARE lock on its
//    restaurant row (foreign key), so a visitor's order for the demo waits for the reset, and an
//    in-flight one finishes first and is then deleted. Other restaurants are never locked.
// 4. GUARD: a restaurant with the demo slug that is NOT isDemo -> refuse, change nothing.
// 5. Delete ONLY rows of the demo restaurant (and the three demo users), recreate everything.
// 6. Verify the stock ledger with the same rules as scripts/check-inventory.ts; any problem rolls
//    back the whole reset.
//
// TIME: every timestamp is <= asOf (default now). Local times (Africa/Casablanca) are turned into
// instants by the DATABASE (... AT TIME ZONE ...), never by Node's Intl (stale tz data). The
// pseudo-random generator is seeded from the local date string, so a second run with the same
// asOf produces identical data (table codes 2..8 and the first user ids are random by design).
//
// Users: created INSIDE the transaction exactly like Better Auth 1.7.25's signUpEmail writes them
// (node_modules/better-auth/dist/api/routes/sign-up.mjs + db/internal-adapter.mjs): a 32-character
// [a-zA-Z0-9] id, lowercased email, emailVerified false, image null, createdAt/updatedAt now; one
// account with providerId "credential", accountId = user id, password = hashPassword(password)
// (better-auth/crypto, the default hasher). The demo users KEEP their ids across resets (updated in
// place, matched by email; created only when missing): a demo write that authenticated before the
// reset and waited for its gate then still points at an existing user and gets NOT_FOUND /
// ALREADY_MOVED, never a foreign-key error (test-growth-caps, Dec 10). Their sessions, accounts,
// memberships and invitations are deleted and the account recreated, so every reset logs everyone
// out and the password always equals DEMO_PASSWORD, as when the users were deleted and recreated.
import { generateRandomString, hashPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { RESTAURANT_TIME_ZONE } from "@/lib/time-zone";
import { TEMPO_BUDGET_MIN } from "@/lib/tempo";
import { generateTableCode } from "@/lib/table-code";
import { parseQuantity, UNIT_KIND_OF, type DisplayUnit } from "@/lib/inventory-units";
import { restockAverage, snapshotValue } from "@/lib/cost-math";
import { verifyInventory } from "@/lib/inventory-integrity";
import { DEMO_NAMES, demoPassword, demoResetLockKey, withOverrides, type DemoConfig } from "@/lib/demo-config";
import { INGREDIENTS, MENU, NOTES, type DemoChoice, type Tr } from "@/lib/demo-content";
import { DEMO_PHOTOS, DEMO_PHOTO_SIDE, demoPhotoUrls } from "@/lib/demo-photos";
import { boundIdleInTransaction, DEMO_RESET_IDLE_SECONDS } from "@/lib/tx-idle";
import { withDeadlockRetry } from "@/lib/deadlock-retry";

type Tx = Prisma.TransactionClient;
const TZ = RESTAURANT_TIME_ZONE;
const DAYS = 30;
const LOCALES = ["en", "fr", "ar"] as const;
const TX = { maxWait: 15_000, timeout: 120_000 } as const;
const CHUNK = 2_000;

export class DemoGuardError extends Error {
  constructor(slug: string) {
    super(`a restaurant with slug "${slug}" exists and is NOT a demo restaurant: refusing to touch it`);
    this.name = "DemoGuardError";
  }
}
export class DemoIntegrityError extends Error {
  constructor(readonly problems: string[]) {
    super(`demo seed failed the inventory integrity check (${problems.length} problem(s))`);
    this.name = "DemoIntegrityError";
  }
}

export type ResetOptions = {
  config?: Partial<DemoConfig>;
  asOf?: Date;
  password?: string;
  // TEST ONLY: throw after everything was written and verified, to prove the rollback.
  failBeforeCommit?: boolean;
  // TEST ONLY: called inside the transaction after the delete phase (to probe locks, etc.).
  onPhase?: (phase: "deleted" | "inserted") => Promise<void>;
  // TEST ONLY: the first N attempts throw a fake deadlock (Prisma P2034) right after taking the
  // advisory lock, to prove the bounded retry; and an injectable backoff sleep.
  simulateDeadlocks?: number;
  retrySleep?: (ms: number) => Promise<void>;
  // TEST ONLY: the idle-in-transaction bound of this reset (default DEMO_RESET_IDLE_SECONDS). A test that HOLDS a
  // reset open (scripts/test-demo-throttle.ts) must stay under it however slow the database answers meanwhile.
  idleSeconds?: number;
};
export type ResetCounts = {
  categories: number; dishes: number; optionGroups: number; ingredients: number; recipeLines: number; tables: number;
  orders: number; lines: number; choices: number; movements: number;
  active: { PENDING: number; PREPARING: number; READY: number };
  deleted: { orders: number; movements: number; users: number };
};
export type ResetResult =
  | { status: "done"; restaurantId: string; counts: ResetCounts; timings: Record<string, number>; retries: number }
  | { status: "already-running"; retries: number };

// ---- Deterministic pseudo-random generator ---------------------------------------------------

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function weighted<T>(rand: () => number, items: T[], weight: (t: T) => number): T {
  const total = items.reduce((s, i) => s + weight(i), 0);
  let x = rand() * total;
  for (const i of items) {
    x -= weight(i);
    if (x < 0) return i;
  }
  return items[items.length - 1];
}
const chunks = <T>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => rows.slice(i * CHUNK, (i + 1) * CHUNK));

// Base units in one display unit (kg = 1000 g); quantities are thousandths of the base unit.
const BASE_PER_DISPLAY: Record<DisplayUnit, number> = { G: 1, KG: 1000, ML: 1, L: 1000, PC: 1 };
// Restock grid: 0.1 kg / 0.1 l / 10 g / 10 ml / 1 piece (in thousandths of the base unit).
const GRID: Record<DisplayUnit, bigint> = { G: BigInt(10_000), KG: BigInt(100_000), ML: BigInt(10_000), L: BigInt(100_000), PC: BigInt(1_000) };
const qty = (input: string, unit: DisplayUnit) => {
  const q = parseQuantity(input, unit, { allowZero: true });
  if (!q.ok) throw new Error(`demo content: bad quantity ${input} ${unit}`);
  return BigInt(q.value);
};
const ceilGrid = (v: bigint, unit: DisplayUnit) => {
  const g = GRID[unit];
  const r = ((v + g - BigInt(1)) / g) * g;
  return r < g ? g : r;
};

// ---- Local time, computed by the database ------------------------------------------------------

async function localDays(tx: Tx, asOf: Date) {
  return tx.$queryRaw<{ day: string; dow: number }[]>`
    WITH today AS (SELECT ((${asOf.toISOString()}::timestamptz) AT TIME ZONE ${TZ})::date AS d)
    SELECT to_char(g, 'YYYY-MM-DD') AS day, EXTRACT(ISODOW FROM g)::int AS dow
    FROM today, generate_series((today.d - ${DAYS - 1}::int)::timestamp, today.d::timestamp, interval '1 day') AS g
    ORDER BY g`;
}

// Local (day, second of day) -> UTC instant, by Postgres' tz rules, in ONE query.
async function instants(tx: Tx, pairs: { day: string; sec: number }[]): Promise<Date[]> {
  if (pairs.length === 0) return [];
  const rows = await tx.$queryRaw<{ i: bigint; at: Date }[]>`
    SELECT p.i, ((p.day::date + make_interval(secs => p.sec)) AT TIME ZONE ${TZ}) AT TIME ZONE 'UTC' AS at
    FROM unnest(${pairs.map((p) => p.day)}::text[], ${pairs.map((p) => p.sec)}::int[]) WITH ORDINALITY AS p(day, sec, i)
    ORDER BY p.i`;
  return rows.map((r) => r.at);
}

// ---- The reset ----------------------------------------------------------------------------------

export async function resetDemo(options: ResetOptions = {}): Promise<ResetResult> {
  // Bounded retry on a lost deadlock ONLY (SQLSTATE 40P01 / P2034): at most 2 more attempts after a
  // 1-3 s backoff, each a NEW transaction that retakes the advisory lock and the Restaurant row lock.
  // Every other error is thrown at once. The number of retries is in the result (a count, no details).
  const { value: result, retries } = await withDeadlockRetry((attempt) => runReset(options, attempt), { sleep: options.retrySleep });
  result.retries = retries;
  if (result.status === "done") {
    // Fresh planner statistics for the bulk-loaded tables (ANALYZE never blocks reads or writes),
    // so the stats page does not plan against stale row counts right after a reset. Not fatal.
    const t = Date.now();
    try {
      await prisma.$executeRaw`ANALYZE "Order", "OrderItem", "OrderItemChoice", "StockMovement"`;
    } catch (error) {
      const e = error as { name?: string; code?: string };
      console.error("demo reset: analyze failed", { name: e?.name, code: e?.code });
    }
    result.timings.analyzeMs = Date.now() - t;
  }
  return result;
}

async function runReset(options: ResetOptions, attempt = 0): Promise<ResetResult> {
  const config = withOverrides(options.config);
  const password = options.password ?? demoPassword();
  const asOf = options.asOf ?? new Date();
  const started = Date.now();
  // Hash before the transaction (scrypt is deliberately slow; keep the locks short).
  const hashes = await Promise.all([0, 1, 2].map(() => hashPassword(password)));
  const timings: Record<string, number> = { hashMs: Date.now() - started };

  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx, options.idleSeconds ?? DEMO_RESET_IDLE_SECONDS); // lib/tx-idle.ts
    const t0 = Date.now();
    const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${demoResetLockKey(config.slug)})) AS ok`;
    if (!lock.ok) return { status: "already-running" as const, retries: 0 };
    if (attempt < (options.simulateDeadlocks ?? 0)) throw Object.assign(new Error("simulated deadlock (test)"), { code: "P2034" });
    await tx.$queryRaw`SELECT set_config('kadence.skip_order_ping', 'on', true)`;

    const existing = await tx.$queryRaw<{ id: string; isDemo: boolean }[]>`
      SELECT "id", "isDemo" FROM "Restaurant" WHERE "slug" = ${config.slug} FOR UPDATE`;
    if (existing[0] && !existing[0].isDemo) throw new DemoGuardError(config.slug);

    // ---- Delete (demo restaurant only, foreign-key-safe order) ----
    const deleted = { orders: 0, movements: 0, users: 0 };
    let rid: string;
    if (existing[0]) {
      rid = existing[0].id;
      deleted.movements = (await tx.stockMovement.deleteMany({ where: { restaurantId: rid } })).count;
      await tx.orderItem.deleteMany({ where: { order: { restaurantId: rid } } }); // choices cascade
      deleted.orders = (await tx.order.deleteMany({ where: { restaurantId: rid } })).count;
      await tx.menuItem.deleteMany({ where: { restaurantId: rid } }); // recipes, options, translations cascade
      await tx.ingredient.deleteMany({ where: { restaurantId: rid } });
      await tx.category.deleteMany({ where: { restaurantId: rid } });
      await tx.diningTable.deleteMany({ where: { restaurantId: rid } });
      await tx.invitation.deleteMany({ where: { restaurantId: rid } });
      await tx.membership.deleteMany({ where: { restaurantId: rid } });
      await tx.restaurant.update({ where: { id: rid }, data: { name: config.name, currency: config.currency, autoHideOutOfStock: false, isDemo: true } });
    } else {
      rid = (await tx.restaurant.create({ data: { slug: config.slug, name: config.name, currency: config.currency, isDemo: true, autoHideOutOfStock: false }, select: { id: true } })).id;
    }
    // Demo users: kept (stable ids, see the header); everything that hangs off them is cleared.
    const demoEmails = Object.values(config.emails).map((e) => e.toLowerCase());
    const kept = await tx.user.findMany({ where: { email: { in: demoEmails } }, select: { id: true, email: true } });
    const keptIds = kept.map((u) => u.id);
    if (keptIds.length > 0) {
      await tx.session.deleteMany({ where: { userId: { in: keptIds } } });
      await tx.account.deleteMany({ where: { userId: { in: keptIds } } });
      await tx.invitation.deleteMany({ where: { invitedById: { in: keptIds } } });
      await tx.membership.deleteMany({ where: { userId: { in: keptIds } } });
    }
    deleted.users = keptIds.length; // users whose sessions, accounts and memberships were replaced
    timings.deleteMs = Date.now() - t0;
    await options.onPhase?.("deleted");

    // ---- Users (mirrors Better Auth's signUpEmail, see the header) ----
    const now = new Date();
    const roles = ["owner", "kitchen", "waiter"] as const;
    const keptId = new Map(kept.map((u) => [u.email.toLowerCase(), u.id]));
    const users = roles.map((role, i) => ({
      id: keptId.get(config.emails[role].toLowerCase()) ?? generateRandomString(32, "a-z", "A-Z", "0-9"),
      name: DEMO_NAMES[role],
      email: config.emails[role].toLowerCase(),
      emailVerified: false,
      image: null,
      createdAt: now,
      updatedAt: now,
      hash: hashes[i],
    }));
    const userRow = (u: (typeof users)[number]) => ({ name: u.name, email: u.email, emailVerified: u.emailVerified, image: u.image, createdAt: u.createdAt, updatedAt: u.updatedAt });
    for (const u of users.filter((x) => keptIds.includes(x.id))) await tx.user.update({ where: { id: u.id }, data: userRow(u) });
    await tx.user.createMany({ data: users.filter((x) => !keptIds.includes(x.id)).map((u) => ({ id: u.id, ...userRow(u) })) });
    await tx.account.createMany({
      data: users.map((u) => ({ id: generateRandomString(32, "a-z", "A-Z", "0-9"), userId: u.id, providerId: "credential", accountId: u.id, password: u.hash, createdAt: now, updatedAt: now })),
    });
    const [owner, kitchen, waiter] = users;
    await tx.membership.createMany({ data: [
      { userId: owner.id, restaurantId: rid, role: "OWNER" },
      { userId: kitchen.id, restaurantId: rid, role: "KITCHEN" },
      { userId: waiter.id, restaurantId: rid, role: "WAITER" },
    ] });

    // ---- Menu, options, ingredients, recipes, tables ----
    const p = `dm${rid.slice(-10)}`; // id prefix, unique to this restaurant
    let n = 0;
    const id = (kind: string) => `${p}${kind}${(++n).toString(36).padStart(5, "0")}`;
    const tr = (name: Tr) => LOCALES.map((locale) => ({ locale, name: name[locale] }));

    const ingredientId = new Map<string, string>();
    const unitOf = new Map<string, DisplayUnit>();
    const priceOf = new Map<string, number>();
    await tx.ingredient.createMany({
      data: INGREDIENTS.map((i) => {
        const iid = id("i");
        ingredientId.set(i.key, iid);
        unitOf.set(iid, i.unit);
        priceOf.set(iid, i.price);
        return { id: iid, restaurantId: rid, name: i.name.fr, unitKind: UNIT_KIND_OF[i.unit], displayUnit: i.unit, lowStockThreshold: qty(i.threshold, i.unit) };
      }),
    });
    const recipeOf = (lines: [string, string][]) => lines.map(([key, q]) => {
      const iid = ingredientId.get(key);
      if (!iid) throw new Error(`demo content: unknown ingredient ${key}`);
      return { ingredientId: iid, quantity: qty(q, unitOf.get(iid)!) };
    });

    type SeedChoice = { id: string; name: string; delta: number; recipe: { ingredientId: string; quantity: bigint }[]; groupName: string; position: number };
    type SeedGroup = { id: string; required: boolean; choices: SeedChoice[]; source: { choices: DemoChoice[] } };
    type SeedDish = { id: string; name: string; price: number; weight: number; recipe: { ingredientId: string; quantity: bigint }[]; groups: SeedGroup[] };
    const dishes: SeedDish[] = [];
    const categoryRows: Prisma.CategoryCreateManyInput[] = [];
    const categoryTr: Prisma.CategoryTranslationCreateManyInput[] = [];
    const itemRows: Prisma.MenuItemCreateManyInput[] = [];
    const itemTr: Prisma.MenuItemTranslationCreateManyInput[] = [];
    const groupRows: Prisma.OptionGroupCreateManyInput[] = [];
    const groupTr: Prisma.OptionGroupTranslationCreateManyInput[] = [];
    const choiceRows: Prisma.OptionChoiceCreateManyInput[] = [];
    const choiceTr: Prisma.OptionChoiceTranslationCreateManyInput[] = [];
    const recipeRows: Prisma.RecipeLineCreateManyInput[] = [];
    const choiceRecipeRows: Prisma.ChoiceRecipeLineCreateManyInput[] = [];
    // Demo photos (lib/demo-photos.ts): /public files, all four columns or none (CHECK MenuItem_photo_all_or_none).
    const photoColumns = (key: string) => DEMO_PHOTOS[key] ? { ...demoPhotoUrls(key), imageWidth: DEMO_PHOTO_SIDE, imageHeight: DEMO_PHOTO_SIDE } : {};
    MENU.forEach((cat, ci) => {
      const cid = id("c");
      categoryRows.push({ id: cid, restaurantId: rid, name: cat.name.fr, sortOrder: ci });
      categoryTr.push(...tr(cat.name).map((t) => ({ ...t, categoryId: cid })));
      cat.dishes.forEach((d, di) => {
        const did = id("d");
        itemRows.push({ id: did, restaurantId: rid, categoryId: cid, name: d.name.fr, description: d.description.fr, price: d.price, sortOrder: di, recipeNotes: d.recipeNotes ?? null, isAvailable: true, ...photoColumns(d.key) });
        itemTr.push(...LOCALES.map((locale) => ({ locale, name: d.name[locale], description: d.description[locale], menuItemId: did })));
        const recipe = recipeOf(d.recipe);
        recipeRows.push(...recipe.map((r) => ({ ...r, id: id("r"), menuItemId: did })));
        const groups: SeedGroup[] = (d.groups ?? []).map((g, gi) => {
          const gid = id("g");
          groupRows.push({ id: gid, menuItemId: did, name: g.name.fr, required: g.required, sortOrder: gi });
          groupTr.push(...tr(g.name).map((t) => ({ ...t, groupId: gid })));
          const choices = g.choices.map((c, chi) => {
            const chid = id("h");
            choiceRows.push({ id: chid, groupId: gid, name: c.name.fr, priceDelta: c.delta, isAvailable: true, sortOrder: chi });
            choiceTr.push(...tr(c.name).map((t) => ({ ...t, choiceId: chid })));
            const extra = recipeOf(c.recipe ?? []);
            choiceRecipeRows.push(...extra.map((r) => ({ ...r, id: id("x"), optionChoiceId: chid })));
            return { id: chid, name: c.name.fr, delta: c.delta, recipe: extra, groupName: g.name.fr, position: gi };
          });
          return { id: gid, required: g.required, choices, source: g };
        });
        dishes.push({ id: did, name: d.name.fr, price: d.price, weight: d.weight, recipe, groups });
      });
    });
    await tx.category.createMany({ data: categoryRows });
    await tx.categoryTranslation.createMany({ data: categoryTr });
    await tx.menuItem.createMany({ data: itemRows });
    await tx.menuItemTranslation.createMany({ data: itemTr });
    if (groupRows.length) await tx.optionGroup.createMany({ data: groupRows });
    if (groupTr.length) await tx.optionGroupTranslation.createMany({ data: groupTr });
    if (choiceRows.length) await tx.optionChoice.createMany({ data: choiceRows });
    if (choiceTr.length) await tx.optionChoiceTranslation.createMany({ data: choiceTr });
    await tx.recipeLine.createMany({ data: recipeRows });
    if (choiceRecipeRows.length) await tx.choiceRecipeLine.createMany({ data: choiceRecipeRows });

    const tables = Array.from({ length: config.tableCount }, (_, i) => ({
      id: id("t"), restaurantId: rid, number: i + 1, code: i === 0 ? config.table1Code : generateTableCode(),
    }));
    await tx.diningTable.createMany({ data: tables });

    // ---- History (deterministic) ----
    const days = await localDays(tx, asOf);
    const today = days[days.length - 1].day;
    const rand = mulberry32(hashString(today));
    const HOURS: [number, number][] = [[10, 2], [11, 3], [12, 8], [13, 9], [14, 5], [15, 2], [16, 2], [17, 2], [18, 3], [19, 7], [20, 9], [21, 8], [22, 4]];
    type Line = { dish: SeedDish; quantity: number; choices: SeedChoice[]; note: string | null };
    type SeedOrder = { id: string; table: number; dayIndex: number; at?: Date; local?: { day: string; sec: number }; status: "SERVED" | "PENDING" | "PREPARING" | "READY"; lines: Line[] };
    const makeLines = (): Line[] => {
      const count = weighted(rand, [1, 2, 3, 4, 5], (k) => [30, 30, 20, 12, 8][k - 1]);
      const lines: Line[] = [];
      for (let k = 0; k < count; k++) {
        const dish = weighted(rand, dishes, (d) => d.weight);
        const choices: SeedChoice[] = [];
        for (const g of dish.groups) {
          if (g.required || rand() < 0.4) choices.push(g.choices[Math.floor(rand() * g.choices.length)]);
        }
        const note = rand() < 0.08 ? NOTES[Math.floor(rand() * NOTES.length)] : null;
        const quantity = weighted(rand, [1, 2, 3], (q) => [80, 15, 5][q - 1]);
        const same = lines.find((l) => l.dish === dish && l.note === note && l.choices.map((c) => c.id).join() === choices.map((c) => c.id).join());
        if (same) same.quantity = Math.min(20, same.quantity + quantity);
        else lines.push({ dish, quantity, choices, note });
      }
      return lines;
    };
    const orders: SeedOrder[] = [];
    days.forEach((d, dayIndex) => {
      const factor = d.dow === 5 || d.dow === 6 ? 1.35 : d.dow === 7 ? 1.1 : 1;
      const count = Math.max(25, Math.min(60, Math.round((25 + rand() * 20) * factor)));
      for (let k = 0; k < count; k++) {
        const [hour] = weighted(rand, HOURS, (h) => h[1]);
        const sec = hour * 3600 + Math.floor(rand() * 3600);
        orders.push({ id: id("o"), table: 1 + Math.floor(rand() * config.tableCount), dayIndex, local: { day: d.day, sec }, status: "SERVED", lines: makeLines() });
      }
    });
    const orderTimes = await instants(tx, orders.map((o) => o.local!));
    orders.forEach((o, i) => (o.at = orderTimes[i]));
    // Nothing in the future; nothing in the last 60 minutes except the active orders below
    // (so table 1, the landing page's table, has no recent order and no PENDING order).
    const cutoff = asOf.getTime() - 60 * 60_000;
    const history = orders.filter((o) => o.at!.getTime() <= cutoff);
    const freeTables = Array.from({ length: config.tableCount - 1 }, (_, i) => i + 2);
    for (let i = freeTables.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [freeTables[i], freeTables[j]] = [freeTables[j], freeTables[i]];
    }
    const activeStatuses = ["PENDING", "PENDING", "PENDING", "PREPARING", "PREPARING", "READY", "READY"] as const;
    // Active orders sit 5 to 55 minutes before asOf. In the FIRST HOUR of the local day that window
    // reaches into the previous day, which would leave "today" without any order (the history stops
    // 60 minutes before asOf) and put unserved orders on yesterday. So each active time is clamped to
    // no earlier than local midnight of asOf's day (+ i seconds, never after asOf). The random draws
    // are unchanged (same calls, same order), and outside the first hour the clamp never applies:
    // the daily 06:00 reset produces exactly the same data as before.
    const [dayStart] = await instants(tx, [{ day: today, sec: 0 }]);
    const active: SeedOrder[] = activeStatuses.slice(0, freeTables.length).map((status, i) => ({
      id: id("o"), table: freeTables[i], dayIndex: DAYS - 1, status,
      at: new Date(Math.max(
        asOf.getTime() - (5 + Math.floor(rand() * 50)) * 60_000 - Math.floor(rand() * 60) * 1000,
        Math.min(dayStart.getTime() + i * 1000, asOf.getTime()),
      )),
      lines: makeLines(),
    }));
    const allOrders = [...history, ...active];

    // ---- Stock ledger simulation (same functions and order as the replay) ----
    type Event =
      | { kind: "restock"; at: Date; ing: string; qty: bigint; cost: bigint }
      | { kind: "waste"; at: Date; ing: string; qty: bigint }
      | { kind: "stocktake"; at: Date; ing: string }
      | { kind: "consume"; at: Date; order: SeedOrder };
    const needOf = (o: SeedOrder) => {
      const need = new Map<string, bigint>();
      for (const l of o.lines) {
        for (const r of [...l.dish.recipe, ...l.choices.flatMap((c) => c.recipe)]) {
          need.set(r.ingredientId, (need.get(r.ingredientId) ?? BigInt(0)) + r.quantity * BigInt(l.quantity));
        }
      }
      return need;
    };
    const consumed = allOrders.filter((o) => o.status !== "PENDING");
    // Weekly need per ingredient, to size the restocks (day 0, 7, 14, 21, 28 at 07:00 local).
    const slots = [0, 7, 14, 21, 28];
    const slotOf = (dayIndex: number) => slots.filter((s) => s <= dayIndex).length - 1;
    const weekly = slots.map(() => new Map<string, bigint>());
    for (const o of consumed) for (const [ing, q] of needOf(o)) weekly[slotOf(o.dayIndex)].set(ing, (weekly[slotOf(o.dayIndex)].get(ing) ?? BigInt(0)) + q);
    const pairs: { day: string; sec: number }[] = [];
    const restockPlan: { slot: number; ing: string; qty: bigint; cost: bigint }[] = [];
    slots.forEach((dayIndex, slot) => {
      for (const iid of ingredientId.values()) {
        const unit = unitOf.get(iid)!;
        const need = weekly[slot].get(iid) ?? BigInt(0);
        const factor = BigInt(Math.round((115 + rand() * 20) * 10)); // 1.15 .. 1.35, in thousandths
        const buffer = slot === 0 ? need / BigInt(2) : BigInt(0);
        const q = ceilGrid((need * factor) / BigInt(1000) + buffer, unit);
        const display = Number(q) / 1000 / BASE_PER_DISPLAY[unit];
        const cost = BigInt(Math.max(1, Math.round(display * priceOf.get(iid)! * (0.9 + rand() * 0.2))));
        restockPlan.push({ slot, ing: iid, qty: q, cost });
      }
      pairs.push({ day: days[dayIndex].day, sec: 7 * 3600 });
    });
    const wastePlan = Array.from({ length: 6 }, () => ({
      ing: [...ingredientId.values()][Math.floor(rand() * ingredientId.size)],
      dayIndex: 2 + Math.floor(rand() * 25),
      share: 2 + Math.floor(rand() * 4),
    }));
    for (const w of wastePlan) pairs.push({ day: days[w.dayIndex].day, sec: 23 * 3600 + 30 * 60 });
    pairs.push({ day: days[26].day, sec: 23 * 3600 + 45 * 60 }); // stocktake
    const fixed = await instants(tx, pairs);
    const events: Event[] = [];
    for (const r of restockPlan) events.push({ kind: "restock", at: fixed[r.slot], ing: r.ing, qty: r.qty, cost: r.cost });
    wastePlan.forEach((w, i) => {
      const unit = unitOf.get(w.ing)!;
      const base = restockPlan.find((r) => r.slot === slotOf(w.dayIndex) && r.ing === w.ing)!.qty;
      events.push({ kind: "waste", at: fixed[slots.length + i], ing: w.ing, qty: ceilGrid((base * BigInt(w.share)) / BigInt(100), unit) });
    });
    events.push({ kind: "stocktake", at: fixed[slots.length + wastePlan.length], ing: ingredientId.get("oil")! });
    const startedAt = new Map<string, number>(); // when preparation started (= consumption), per order
    for (const o of consumed) {
      const delay = o.status === "SERVED" ? (2 + Math.floor(rand() * 6)) * 60_000 : 60_000;
      // Never before the order itself (only matters for an active order clamped next to asOf).
      const at = Math.max(o.at!.getTime(), Math.min(o.at!.getTime() + delay, asOf.getTime() - 1_000));
      startedAt.set(o.id, at);
      events.push({ kind: "consume", at: new Date(at), order: o });
    }
    // Order.statusChangedAt: when the order entered its CURRENT status (kitchen board tempo). Derived from
    // the times above with NO extra random draws, so the seed stays deterministic. PENDING: NULL (never
    // moved; the board uses createdAt). PREPARING: the start. READY: 11 minutes after the order was placed,
    // clamped to [start, asOf - 1 min], so the board shows a mix of fresh and late tickets. SERVED:
    // most orders 10 to 19 minutes after the start (17 to 26 minutes after ordering, on tempo); about
    // one in nine is late, served 1 to 15 minutes past TEMPO_BUDGET_MIN after ordering, so Sales "On
    // tempo" reads about 85-92% (owner, Dec 10). Busier hours (HOURS weight) are more often late:
    // 2% at the quietest hour up to 14% at the busiest. The choice and the minutes come from a hash
    // of the order id (ids are a counter), never from rand(), so every other seeded value is unchanged
    // and the same asOf still gives the same data. Never after asOf.
    const hourWeight = new Map(HOURS);
    const maxWeight = Math.max(...HOURS.map((h) => h[1]));
    const hash01 = (key: string) => {
      let h = 0x811c9dc5; // FNV-1a, 32 bits
      for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
      return (h >>> 0) / 2 ** 32;
    };
    const statusChangedAt = (o: SeedOrder): number | null => {
      const start = startedAt.get(o.id);
      if (start === undefined) return null;
      if (o.status === "PREPARING") return start;
      if (o.status === "READY") return Math.max(start, Math.min(o.at!.getTime() + 11 * 60_000, asOf.getTime() - 60_000));
      const weight = o.local ? (hourWeight.get(Math.floor(o.local.sec / 3600)) ?? 0) : 0;
      const late = hash01(`${o.id}:late`) < 0.02 + 0.12 * (weight / maxWeight);
      const minutes = Math.floor(hash01(`${o.id}:min`) * (late ? 15 : 10));
      const served = late ? o.at!.getTime() + (TEMPO_BUDGET_MIN + 1 + minutes) * 60_000 : start + (10 + minutes) * 60_000;
      return Math.max(start, Math.min(served, asOf.getTime() - 1_000));
    };
    const order = { restock: 0, stocktake: 1, waste: 2, consume: 3 };
    const live = events.filter((e) => e.at.getTime() <= asOf.getTime());
    live.sort((a, b) => a.at.getTime() - b.at.getTime() || order[a.kind] - order[b.kind]);

    const state = new Map<string, { onHand: bigint; avg: bigint | null; last: number }>();
    for (const iid of ingredientId.values()) state.set(iid, { onHand: BigInt(0), avg: null, last: 0 });
    const stamp = (iid: string, at: Date) => {
      const s = state.get(iid)!;
      s.last = Math.max(at.getTime(), s.last + 1); // strictly increasing per ingredient
      return new Date(s.last);
    };
    const movements: Prisma.StockMovementCreateManyInput[] = [];
    const costComplete = new Map<string, boolean>();
    let seq = 0;
    for (const e of live) {
      if (e.kind === "restock") {
        const s = state.get(e.ing)!;
        s.avg = restockAverage(s.onHand, s.avg, e.qty, e.cost);
        s.onHand += e.qty;
        movements.push({ id: id("m"), restaurantId: rid, ingredientId: e.ing, type: "RESTOCK", delta: e.qty, costCentimes: Number(e.cost), createdById: owner.id, idempotencyKey: `seed:${++seq}`, createdAt: stamp(e.ing, e.at) });
      } else if (e.kind === "waste") {
        const s = state.get(e.ing)!;
        const snap = snapshotValue(e.qty, s.avg);
        s.onHand -= e.qty;
        movements.push({ id: id("m"), restaurantId: rid, ingredientId: e.ing, type: "WASTE", delta: -e.qty, createdById: owner.id, idempotencyKey: `seed:${++seq}`, createdAt: stamp(e.ing, e.at), valueCentimes: snap?.valueCentimes ?? null, unitCostMicro: snap?.unitCostMicro ?? null, note: "Périmé" });
      } else if (e.kind === "stocktake") {
        const s = state.get(e.ing)!;
        const counted = s.onHand > BigInt(0) ? ((s.onHand * BigInt(98)) / BigInt(100) / BigInt(1000)) * BigInt(1000) : BigInt(0);
        movements.push({ id: id("m"), restaurantId: rid, ingredientId: e.ing, type: "STOCKTAKE", delta: counted - s.onHand, createdById: owner.id, idempotencyKey: `seed:${++seq}`, createdAt: stamp(e.ing, e.at) });
        s.onHand = counted;
      } else {
        const need = needOf(e.order);
        // Same rule as consumeForOrder: every line has a base recipe and every needed
        // ingredient has a known average at this moment (seeded dishes and choices all exist).
        costComplete.set(e.order.id, e.order.lines.length > 0 && e.order.lines.every((l) => l.dish.recipe.length > 0) &&
          [...need.keys()].every((iid) => state.get(iid)!.avg !== null));
        for (const iid of [...need.keys()].sort()) {
          const s = state.get(iid)!;
          const q = need.get(iid)!;
          const snap = snapshotValue(q, s.avg);
          s.onHand -= q;
          movements.push({ id: id("m"), restaurantId: rid, ingredientId: iid, type: "CONSUMPTION", delta: -q, orderId: e.order.id, createdById: kitchen.id, idempotencyKey: `consume:${e.order.id}:${iid}`, createdAt: stamp(iid, e.at), valueCentimes: snap?.valueCentimes ?? null, unitCostMicro: snap?.unitCostMicro ?? null });
        }
      }
    }

    // ---- Bulk inserts ----
    const t1 = Date.now();
    const tableId = new Map(tables.map((t) => [t.number, t.id]));
    const orderRows = allOrders.map((o) => ({ id: o.id, restaurantId: rid, tableId: tableId.get(o.table)!, status: o.status, createdAt: o.at!, statusChangedAt: statusChangedAt(o), costComplete: costComplete.get(o.id) ?? null }));
    const lineRows: Prisma.OrderItemCreateManyInput[] = [];
    const choiceSnapshots: Prisma.OrderItemChoiceCreateManyInput[] = [];
    for (const o of allOrders) {
      for (const l of o.lines) {
        const lid = id("l");
        lineRows.push({ id: lid, orderId: o.id, menuItemId: l.dish.id, name: l.dish.name, unitPrice: l.dish.price + l.choices.reduce((s, c) => s + c.delta, 0), quantity: l.quantity, note: l.note });
        for (const c of l.choices) choiceSnapshots.push({ orderItemId: lid, groupName: c.groupName, choiceName: c.name, priceDelta: c.delta, optionChoiceId: c.id, sortOrder: c.position });
      }
    }
    const timed = async (label: string, fn: () => Promise<unknown>) => {
      const t = Date.now();
      await fn();
      timings[label] = Date.now() - t;
    };
    // Bulk inserts: each chunk is ONE bound parameter holding a compact JSON array, expanded in SQL
    // with explicit casts. Measured on trial runs from a home connection to the dev database: the
    // database inserts 2,000 movements in ~300 ms (EXPLAIN ANALYZE), but uploading a verbose
    // 750 KB chunk took ~7 s, so movements are sent as short arrays and the repeated values
    // (restaurant id, creator ids, consumption keys) are filled in by SQL. Timestamps travel as
    // epoch milliseconds and are stored as UTC in timestamp(3) WITHOUT time zone (the convention).
    const big = (v: unknown) => (v === null || v === undefined ? null : String(v));
    await timed("ordersMs", async () => {
      for (const c of chunks(orderRows)) {
        const json = JSON.stringify(c.map((o) => [o.id, o.tableId, o.status, o.createdAt.getTime(), o.costComplete, o.statusChangedAt]));
        // statusChangedAt is set in the SAME insert as the status (NULL for PENDING).
        await tx.$executeRaw`
          INSERT INTO "Order" ("id", "restaurantId", "tableId", "status", "createdAt", "costComplete", "statusChangedAt")
          SELECT x->>0, ${rid}, x->>1, (x->>2)::"OrderStatus",
                 (to_timestamp((x->>3)::numeric / 1000) AT TIME ZONE 'UTC')::timestamp(3), (x->>4)::boolean,
                 (to_timestamp((x->>5)::numeric / 1000) AT TIME ZONE 'UTC')::timestamp(3)
          FROM jsonb_array_elements(${json}::jsonb) AS x`;
      }
    });
    await timed("linesMs", async () => {
      for (const c of chunks(lineRows)) {
        const json = JSON.stringify(c.map((l) => [l.id, l.orderId, l.menuItemId ?? null, l.name, l.unitPrice, l.quantity, l.note ?? null]));
        await tx.$executeRaw`
          INSERT INTO "OrderItem" ("id", "orderId", "menuItemId", "name", "unitPrice", "quantity", "note")
          SELECT x->>0, x->>1, x->>2, x->>3, (x->>4)::int, (x->>5)::int, x->>6
          FROM jsonb_array_elements(${json}::jsonb) AS x`;
      }
    });
    await timed("choicesMs", async () => {
      for (const c of chunks(choiceSnapshots)) {
        const json = JSON.stringify(c.map((x) => ({ ...x, id: id("q") })));
        await tx.$executeRaw`
          INSERT INTO "OrderItemChoice" ("id", "orderItemId", "groupName", "choiceName", "priceDelta", "optionChoiceId", "sortOrder")
          SELECT x.id, x."orderItemId", x."groupName", x."choiceName", x."priceDelta", x."optionChoiceId", x."sortOrder"
          FROM jsonb_to_recordset(${json}::jsonb) AS x(id text, "orderItemId" text, "groupName" text, "choiceName" text, "priceDelta" int, "optionChoiceId" text, "sortOrder" int)`;
      }
    });
    await timed("movementsMs", async () => {
      for (const c of chunks(movements)) {
        // [id, ingredientId, type, delta, costCentimes, note, orderId, creator (k|o), epochMs, key|null, value, unitCost]
        const json = JSON.stringify(c.map((m) => [
          m.id, m.ingredientId, m.type, big(m.delta), m.costCentimes ?? null, m.note ?? null, m.orderId ?? null,
          m.createdById === kitchen.id ? "k" : "o", (m.createdAt as Date).getTime(),
          m.type === "CONSUMPTION" ? null : m.idempotencyKey, big(m.valueCentimes), big(m.unitCostMicro),
        ]));
        await tx.$executeRaw`
          INSERT INTO "StockMovement" ("id", "restaurantId", "ingredientId", "type", "delta", "costCentimes", "note", "orderId",
                                       "createdById", "createdAt", "idempotencyKey", "valueCentimes", "unitCostMicro")
          SELECT x->>0, ${rid}, x->>1, (x->>2)::"StockMovementType", (x->>3)::bigint, (x->>4)::int, x->>5, x->>6,
                 CASE x->>7 WHEN 'k' THEN ${kitchen.id} ELSE ${owner.id} END,
                 (to_timestamp((x->>8)::numeric / 1000) AT TIME ZONE 'UTC')::timestamp(3),
                 COALESCE(x->>9, 'consume:' || (x->>6) || ':' || (x->>1)), (x->>10)::bigint, (x->>11)::bigint
          FROM jsonb_array_elements(${json}::jsonb) AS x`;
      }
    });
    const ids = [...state.keys()];
    await tx.$executeRaw`
      UPDATE "Ingredient" i SET "onHand" = v.on_hand, "avgCostMicro" = v.avg
      FROM unnest(${ids}::text[], ${ids.map((k) => state.get(k)!.onHand.toString())}::bigint[],
                  ${ids.map((k) => state.get(k)!.avg?.toString() ?? null)}::bigint[]) AS v(id, on_hand, avg)
      WHERE i."id" = v.id AND i."restaurantId" = ${rid}`;
    timings.insertMs = Date.now() - t1;
    await options.onPhase?.("inserted");

    // ---- Verify with the same rules as check:inventory; any problem rolls everything back ----
    const t2 = Date.now();
    const report = await verifyInventory(tx, { restaurantId: rid });
    timings.verifyMs = Date.now() - t2;
    if (report.problems.length > 0) throw new DemoIntegrityError(report.problems);
    if (options.failBeforeCommit) throw new Error("forced failure (test)");
    timings.totalMs = Date.now() - started;

    return {
      status: "done" as const,
      retries: 0,
      restaurantId: rid,
      counts: {
        categories: categoryRows.length, dishes: itemRows.length, optionGroups: groupRows.length, ingredients: ingredientId.size,
        recipeLines: recipeRows.length + choiceRecipeRows.length, tables: tables.length,
        orders: orderRows.length, lines: lineRows.length, choices: choiceSnapshots.length, movements: movements.length,
        active: { PENDING: active.filter((o) => o.status === "PENDING").length, PREPARING: active.filter((o) => o.status === "PREPARING").length, READY: active.filter((o) => o.status === "READY").length },
        deleted,
      },
      timings,
    };
  }, TX);
}
