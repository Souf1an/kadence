"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { routing } from "@/i18n/routing";
import { getOwnerContextForWrite } from "@/lib/staff";
import type { WriteRefusal } from "@/lib/demo-write-gate";
import type { MenuActionState } from "@/lib/menu-categories";
import { parsePrice } from "@/lib/price";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS, transactionLimitDetail } from "@/lib/tx-options";
import { moveItemIn } from "@/lib/menu-reorder";
import { demoResettingCode, gateRestaurant } from "@/lib/restaurant-lock";
import { CapReached, capsFor } from "@/lib/size-caps";

export type DishError =
  | "NOT_ALLOWED"
  | "NAME_EMPTY"
  | "NAME_TOO_LONG"
  | "NAME_TAKEN"
  | "NOT_FOUND"
  | "PRICE_INVALID"
  | "DESCRIPTION_TOO_LONG"
  | "CATEGORY_INVALID"
  | "TRANSLATION_NAME_REQUIRED"
  | "RECIPE_TOO_LONG"
  | "DEMO_RESETTING"
  | "DISH_LIMIT"
  | WriteRefusal
  | "SERVER_ERROR";

export type DishState = { ok: true } | { ok: false; error: DishError } | null;

const MAX_NAME = 80;
const MAX_DESC = 500;
const MAX_RECIPE = 4000;
const clean = (v: FormDataEntryValue | null) => String(v ?? "").trim();
const fail = (error: DishError): DishState => ({ ok: false, error });
const refresh = () => revalidatePath("/[locale]/kitchen/[slug]/menu", "page");

export async function saveDish(
  slug: string,
  itemId: string | null,
  _prev: DishState,
  formData: FormData,
): Promise<DishState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return fail("NOT_ALLOWED");
  if (staff.status === "refused") return fail(staff.error);
  const restaurantId = staff.restaurant.id;

  const name = clean(formData.get("name"));
  if (!name) return fail("NAME_EMPTY");
  const price = parsePrice(clean(formData.get("price")));
  if (price === null) return fail("PRICE_INVALID");

  const description = clean(formData.get("description"));
  // Private: never shown to customers. Browsers send line breaks as \r\n; count them as one.
  const recipeNotes = clean(formData.get("recipeNotes")).replace(/\r\n/g, "\n");
  if (recipeNotes.length > MAX_RECIPE) return fail("RECIPE_TOO_LONG");
  const categoryId = clean(formData.get("categoryId"));
  const isAvailable = formData.get("isAvailable") === "on";

  const translations = routing.locales.map((locale) => ({
    locale,
    name: clean(formData.get(`tr_name_${locale}`)),
    description: clean(formData.get(`tr_desc_${locale}`)),
  }));

  if ([name, ...translations.map((x) => x.name)].some((v) => v.length > MAX_NAME)) {
    return fail("NAME_TOO_LONG");
  }
  if ([description, ...translations.map((x) => x.description)].some((v) => v.length > MAX_DESC)) {
    return fail("DESCRIPTION_TOO_LONG");
  }
  if (translations.some((x) => x.description && !x.name)) {
    return fail("TRANSLATION_NAME_REQUIRED");
  }

  try {
    const category = await prisma.category.findFirst({
      where: { id: categoryId, restaurantId },
      select: { id: true },
    });
    if (!category) return fail("CATEGORY_INVALID");

    const existing = itemId
      ? await prisma.menuItem.findFirst({
          where: { id: itemId, restaurantId },
          select: { id: true, categoryId: true },
        })
      : null;
    if (itemId && !existing) return fail("NOT_FOUND");

    const clash = await prisma.menuItem.findFirst({
      where: { restaurantId, name, ...(itemId ? { NOT: { id: itemId } } : {}) },
      select: { id: true },
    });
    if (clash) return fail("NAME_TAKEN");

    // New dishes, or dishes moved to another category, go to the end of the list.
    const needsNewOrder = !existing || existing.categoryId !== categoryId;
    let sortOrder = 0;
    if (needsNewOrder) {
      const last = await prisma.menuItem.aggregate({
        where: { categoryId },
        _max: { sortOrder: true },
      });
      sortOrder = (last._max.sortOrder ?? 0) + 1;
    }

    await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      // FIRST row lock (lib/restaurant-lock.ts). Capped paths (a new dish, or an edit moving the dish into
      // another category) take mode "cap" (FOR NO KEY UPDATE) in EVERY restaurant, so they serialize and the
      // caps are hard (lock_timeout only in a demo); isDemo is re-read from the locked row. Other edits
      // need "share" only (nothing unless a demo).
      const gate = await gateRestaurant(tx, restaurantId, needsNewOrder ? "cap" : "share", staff.restaurant.isDemo);
      if (!gate) throw new Error("restaurant not found"); // cannot happen for a valid owner: SERVER_ERROR
      const caps = capsFor(gate.isDemo);
      if (!existing && (await tx.menuItem.count({ where: { restaurantId } })) >= caps.dishes) throw new CapReached("DISH_LIMIT");
      if (needsNewOrder && (await tx.menuItem.count({ where: { restaurantId, categoryId } })) >= caps.dishesPerCategory) {
        throw new CapReached("DISH_LIMIT"); // a new dish, or an edit moving the dish into this category
      }
      const data = {
        name,
        price,
        description: description || null,
        recipeNotes: recipeNotes || null,
        isAvailable,
        categoryId,
      };

      const item = existing
        ? await tx.menuItem.update({
            where: { id: existing.id },
            data: needsNewOrder ? { ...data, sortOrder } : data,
          })
        : await tx.menuItem.create({ data: { ...data, sortOrder, restaurantId } });

      for (const tr of translations) {
        if (tr.name) {
          await tx.menuItemTranslation.upsert({
            where: { menuItemId_locale: { menuItemId: item.id, locale: tr.locale } },
            update: { name: tr.name, description: tr.description || null },
            create: {
              menuItemId: item.id,
              locale: tr.locale,
              name: tr.name,
              description: tr.description || null,
            },
          });
        } else {
          await tx.menuItemTranslation.deleteMany({
            where: { menuItemId: item.id, locale: tr.locale },
          });
        }
      }
    }, STAFF_TX_OPTIONS);

    refresh();
    return { ok: true };
  } catch (error) {
    if (error instanceof CapReached) return fail(error.code as "DISH_LIMIT");
    const resetting = await demoResettingCode(error, restaurantId); // a demo reset is running
    if (resetting) return fail(resetting);
    // An EDIT of a record deleted meanwhile (Prisma P2025, "record to update not found"): NOT_FOUND, not a server error.
    if (itemId && (error as { code?: string })?.code === "P2025") return fail("NOT_FOUND");
    // Name and code only (plus, for P2028, the limit line): Prisma/pg messages can contain the submitted
    // dish text (recipe notes included).
    const e = error as { name?: string; code?: string };
    console.error("saveDish failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return fail("SERVER_ERROR");
  }
}

const logged = (label: string, error: unknown): MenuActionState => {
  // Name and code only (plus, for P2028, the limit line): Prisma/pg messages can contain query details.
  const e = error as { name?: string; code?: string };
  console.error(`${label} failed`, { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
  return { ok: false, error: "SERVER_ERROR" };
};

export async function setAvailability(
  slug: string,
  itemId: string,
  available: boolean,
): Promise<MenuActionState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  try {
    const { count } = await prisma.menuItem.updateMany({
      where: { id: itemId, restaurantId: staff.restaurant.id },
      data: { isAvailable: available },
    });
    if (count === 0) return { ok: false, error: "NOT_FOUND" };
    refresh();
    return { ok: true };
  } catch (error) {
    return logged("setAvailability", error);
  }
}

export async function moveItem(
  slug: string,
  itemId: string,
  direction: "up" | "down",
): Promise<MenuActionState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  // Constant cost whatever the list length (lib/menu-reorder.ts); within the dish's own category.
  try {
    if (await moveItemIn(staff.restaurant.id, itemId, direction, { demo: staff.restaurant.isDemo })) refresh();
    return { ok: true };
  } catch (error) {
    const resetting = await demoResettingCode(error, staff.restaurant.id); // a demo reset is running
    if (resetting) return { ok: false, error: resetting };
    return logged("moveItem", error);
  }
}

export async function deleteItem(slug: string, itemId: string): Promise<MenuActionState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  // Order lines keep their copied name and price; their link to the dish is cleared. A transaction
  // only for the gate: that cascade touches order lines a running demo reset may already hold, while
  // the reset still needs this dish (lib/restaurant-lock.ts).
  const restaurantId = staff.restaurant.id;
  try {
    const deleted = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      await gateRestaurant(tx, restaurantId, "share", staff.restaurant.isDemo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
      return (await tx.menuItem.deleteMany({ where: { id: itemId, restaurantId } })).count;
    }, STAFF_TX_OPTIONS);
    if (deleted === 0) return { ok: false, error: "NOT_FOUND" };
  } catch (error) {
    const resetting = await demoResettingCode(error, restaurantId); // a demo reset is running
    if (resetting) return { ok: false, error: resetting };
    return logged("deleteItem", error);
  }
  refresh();
  return { ok: true };
}