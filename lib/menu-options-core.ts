// Dish options (inventory step 2): single-choice groups inside a dish (for example the pasta
// type) and their choices. Database layer, NOT "use server": lib/menu-options.ts wraps every
// function behind getOwnerContext. Each function takes the OWNER's restaurantId and scopes
// every query through the dish (these tables have no restaurantId column):
//   group  -> { menuItem: { restaurantId } }
//   choice -> { group: { menuItem: { restaurantId } } }
// Results are error CODES only. Each operation is one transaction; the parent row (dish for
// groups, group for choices) is locked with SELECT ... FOR UPDATE so the limits (3 groups,
// 1 to 12 choices) and the name checks hold under concurrent requests.
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { routing } from "@/i18n/routing";
import { parsePriceDelta } from "@/lib/price";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { gateRestaurant, knownDemo, type CoreOpts } from "@/lib/restaurant-lock";

export const MAX_GROUPS = 3;
export const MAX_CHOICES = 12;
export const MAX_OPTION_NAME = 60;

export type OptionError =
  | "NAME_EMPTY"
  | "OPTION_NAME_TOO_LONG"
  | "NAME_TAKEN"
  | "PRICE_DELTA_INVALID"
  | "GROUP_LIMIT"
  | "CHOICE_LIMIT"
  | "LAST_CHOICE"
  | "NOT_FOUND";
export type OptionResult = { ok: true; id?: string } | { ok: false; error: OptionError };

type Field = FormDataEntryValue | string | null | undefined;
type Translations = Partial<Record<string, Field>>;
type Tx = Prisma.TransactionClient;

export type GroupInput = { name: Field; required: boolean; translations?: Translations };
export type ChoiceInput = {
  name: Field;
  priceDelta: Field;
  isAvailable?: boolean;
  translations?: Translations;
};
export type NewGroupInput = GroupInput & { firstChoice: ChoiceInput };

const TX = { maxWait: 10_000, timeout: 10_000 } as const;
const fail = (error: OptionError): OptionResult => ({ ok: false, error });
const text = (v: Field) => (typeof v === "string" ? v.trim() : "");

type Names = { name: string; translations: { locale: string; name: string }[] };

function parseNames(name: Field, translations: Translations = {}): Names | OptionError {
  const base = text(name);
  if (!base) return "NAME_EMPTY";
  const trs = routing.locales.map((locale) => ({ locale, name: text(translations[locale]) }));
  if ([base, ...trs.map((t) => t.name)].some((v) => v.length > MAX_OPTION_NAME)) {
    return "OPTION_NAME_TOO_LONG";
  }
  return { name: base, translations: trs };
}

// Blank means 0 (no extra charge).
function parseDelta(v: Field): number | OptionError {
  const raw = text(v);
  if (!raw) return 0;
  return parsePriceDelta(raw) ?? "PRICE_DELTA_INVALID";
}

type ParsedChoice = Names & { priceDelta: number; isAvailable: boolean };
function parseChoice(input: ChoiceInput): ParsedChoice | OptionError {
  const names = parseNames(input.name, input.translations);
  if (typeof names === "string") return names;
  const priceDelta = parseDelta(input.priceDelta);
  if (typeof priceDelta === "string") return priceDelta;
  return { ...names, priceDelta, isAvailable: input.isAvailable ?? true };
}

// Blank translation deletes it (the default name is then shown), like dishes.
async function saveGroupTranslations(tx: Tx, groupId: string, trs: Names["translations"]) {
  for (const tr of trs) {
    if (tr.name) {
      await tx.optionGroupTranslation.upsert({
        where: { groupId_locale: { groupId, locale: tr.locale } },
        update: { name: tr.name },
        create: { groupId, locale: tr.locale, name: tr.name },
      });
    } else {
      await tx.optionGroupTranslation.deleteMany({ where: { groupId, locale: tr.locale } });
    }
  }
}

async function saveChoiceTranslations(tx: Tx, choiceId: string, trs: Names["translations"]) {
  for (const tr of trs) {
    if (tr.name) {
      await tx.optionChoiceTranslation.upsert({
        where: { choiceId_locale: { choiceId, locale: tr.locale } },
        update: { name: tr.name },
        create: { choiceId, locale: tr.locale, name: tr.name },
      });
    } else {
      await tx.optionChoiceTranslation.deleteMany({ where: { choiceId, locale: tr.locale } });
    }
  }
}

// Locks: the dish row (scoped to the restaurant) or the group row (scoped through its dish).
async function lockDish(tx: Tx, restaurantId: string, menuItemId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "MenuItem" WHERE "id" = ${menuItemId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
  return rows.length === 1;
}

async function lockGroup(tx: Tx, restaurantId: string, groupId: string) {
  const rows = await tx.$queryRaw<{ id: string; menuItemId: string }[]>`
    SELECT g."id", g."menuItemId" FROM "OptionGroup" g
    JOIN "MenuItem" m ON m."id" = g."menuItemId"
    WHERE g."id" = ${groupId} AND m."restaurantId" = ${restaurantId}
    FOR UPDATE OF g`;
  return rows[0] ?? null;
}

const groupNameTaken = (tx: Tx, menuItemId: string, name: string, exceptId?: string) =>
  tx.optionGroup.findFirst({
    where: { menuItemId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });

const choiceNameTaken = (tx: Tx, groupId: string, name: string, exceptId?: string) =>
  tx.optionChoice.findFirst({
    where: { groupId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });

// ---- Groups --------------------------------------------------------------------------------

// A new group always comes with its first choice, so a group never has 0 choices.
export async function addGroup(restaurantId: string, menuItemId: string, input: NewGroupInput, opts?: CoreOpts): Promise<OptionResult> {
  const names = parseNames(input.name, input.translations);
  if (typeof names === "string") return fail(names);
  const first = parseChoice(input.firstChoice);
  if (typeof first === "string") return fail(first);

  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    if (!(await lockDish(tx, restaurantId, menuItemId))) return fail("NOT_FOUND");
    const count = await tx.optionGroup.count({ where: { menuItemId } });
    if (count >= MAX_GROUPS) return fail("GROUP_LIMIT");
    if (await groupNameTaken(tx, menuItemId, names.name)) return fail("NAME_TAKEN");
    const last = await tx.optionGroup.aggregate({ where: { menuItemId }, _max: { sortOrder: true } });
    const group = await tx.optionGroup.create({
      data: {
        menuItemId,
        name: names.name,
        required: input.required,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
        translations: { create: names.translations.filter((t) => t.name) },
        choices: {
          create: {
            name: first.name,
            priceDelta: first.priceDelta,
            isAvailable: first.isAvailable,
            sortOrder: 0,
            translations: { create: first.translations.filter((t) => t.name) },
          },
        },
      },
      select: { id: true },
    });
    return { ok: true as const, id: group.id };
  }, TX);
}

export async function updateGroup(restaurantId: string, groupId: string, input: GroupInput, opts?: CoreOpts): Promise<OptionResult> {
  const names = parseNames(input.name, input.translations);
  if (typeof names === "string") return fail(names);

  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const group = await lockGroup(tx, restaurantId, groupId);
    if (!group) return fail("NOT_FOUND");
    // Lock the dish too, so two renames of sibling groups cannot both pass the name check.
    await lockDish(tx, restaurantId, group.menuItemId);
    if (await groupNameTaken(tx, group.menuItemId, names.name, groupId)) return fail("NAME_TAKEN");
    await tx.optionGroup.update({ where: { id: groupId }, data: { name: names.name, required: input.required } });
    await saveGroupTranslations(tx, groupId, names.translations);
    return { ok: true as const };
  }, TX);
}

// Its choices and translations go with it (cascade); order snapshots keep their names and
// lose only their link (SET NULL).
// A transaction only for the gate: the cascade sets OrderItemChoice links to NULL, rows a running demo
// reset may already hold, while the reset still needs this group (lib/restaurant-lock.ts).
export async function deleteGroup(restaurantId: string, groupId: string, opts?: CoreOpts): Promise<OptionResult> {
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const { count } = await tx.optionGroup.deleteMany({ where: { id: groupId, menuItem: { restaurantId } } });
    return count === 1 ? { ok: true as const } : fail("NOT_FOUND");
  }, TX);
}

type Direction = "up" | "down";

async function swapOrder<T extends { id: string }>(
  list: T[],
  id: string,
  direction: Direction,
  write: (id: string, sortOrder: number) => Promise<unknown>,
) {
  const from = list.findIndex((x) => x.id === id);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= list.length) return; // already first/last: nothing to do
  [list[from], list[to]] = [list[to], list[from]];
  for (const [index, x] of list.entries()) await write(x.id, index);
}

export async function moveGroup(restaurantId: string, groupId: string, direction: Direction, opts?: CoreOpts): Promise<OptionResult> {
  if (direction !== "up" && direction !== "down") return fail("NOT_FOUND");
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const group = await lockGroup(tx, restaurantId, groupId);
    if (!group) return fail("NOT_FOUND");
    await lockDish(tx, restaurantId, group.menuItemId);
    const list = await tx.optionGroup.findMany({
      where: { menuItemId: group.menuItemId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    await swapOrder(list, groupId, direction, (id, sortOrder) =>
      tx.optionGroup.update({ where: { id }, data: { sortOrder } }));
    return { ok: true as const };
  }, TX);
}

// ---- Choices -------------------------------------------------------------------------------

export async function addChoice(restaurantId: string, groupId: string, input: ChoiceInput, opts?: CoreOpts): Promise<OptionResult> {
  const choice = parseChoice(input);
  if (typeof choice === "string") return fail(choice);

  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    if (!(await lockGroup(tx, restaurantId, groupId))) return fail("NOT_FOUND");
    const count = await tx.optionChoice.count({ where: { groupId } });
    if (count >= MAX_CHOICES) return fail("CHOICE_LIMIT");
    if (await choiceNameTaken(tx, groupId, choice.name)) return fail("NAME_TAKEN");
    const last = await tx.optionChoice.aggregate({ where: { groupId }, _max: { sortOrder: true } });
    const created = await tx.optionChoice.create({
      data: {
        groupId,
        name: choice.name,
        priceDelta: choice.priceDelta,
        isAvailable: choice.isAvailable,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
        translations: { create: choice.translations.filter((t) => t.name) },
      },
      select: { id: true },
    });
    return { ok: true as const, id: created.id };
  }, TX);
}

async function choiceGroup(tx: Tx, restaurantId: string, choiceId: string) {
  const row = await tx.optionChoice.findFirst({
    where: { id: choiceId, group: { menuItem: { restaurantId } } },
    select: { groupId: true },
  });
  return row?.groupId ?? null;
}

export async function updateChoice(restaurantId: string, choiceId: string, input: ChoiceInput, opts?: CoreOpts): Promise<OptionResult> {
  const choice = parseChoice(input);
  if (typeof choice === "string") return fail(choice);

  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const groupId = await choiceGroup(tx, restaurantId, choiceId);
    if (!groupId || !(await lockGroup(tx, restaurantId, groupId))) return fail("NOT_FOUND");
    if (await choiceNameTaken(tx, groupId, choice.name, choiceId)) return fail("NAME_TAKEN");
    await tx.optionChoice.update({
      where: { id: choiceId },
      data: { name: choice.name, priceDelta: choice.priceDelta, isAvailable: choice.isAvailable },
    });
    await saveChoiceTranslations(tx, choiceId, choice.translations);
    return { ok: true as const };
  }, TX);
}

// A group keeps at least one choice: delete the group instead (LAST_CHOICE).
export async function deleteChoice(restaurantId: string, choiceId: string, opts?: CoreOpts): Promise<OptionResult> {
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const groupId = await choiceGroup(tx, restaurantId, choiceId);
    if (!groupId || !(await lockGroup(tx, restaurantId, groupId))) return fail("NOT_FOUND");
    const count = await tx.optionChoice.count({ where: { groupId } });
    if (count <= 1) return fail("LAST_CHOICE");
    const { count: deleted } = await tx.optionChoice.deleteMany({ where: { id: choiceId, groupId } });
    return deleted === 1 ? { ok: true as const } : fail("NOT_FOUND");
  }, TX);
}

export async function moveChoice(restaurantId: string, choiceId: string, direction: Direction, opts?: CoreOpts): Promise<OptionResult> {
  if (direction !== "up" && direction !== "down") return fail("NOT_FOUND");
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const groupId = await choiceGroup(tx, restaurantId, choiceId);
    if (!groupId || !(await lockGroup(tx, restaurantId, groupId))) return fail("NOT_FOUND");
    const list = await tx.optionChoice.findMany({
      where: { groupId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    await swapOrder(list, choiceId, direction, (id, sortOrder) =>
      tx.optionChoice.update({ where: { id }, data: { sortOrder } }));
    return { ok: true as const };
  }, TX);
}

export async function setChoiceAvailability(restaurantId: string, choiceId: string, available: boolean): Promise<OptionResult> {
  const { count } = await prisma.optionChoice.updateMany({
    where: { id: choiceId, group: { menuItem: { restaurantId } } },
    data: { isAvailable: available === true },
  });
  return count === 1 ? { ok: true } : fail("NOT_FOUND");
}
