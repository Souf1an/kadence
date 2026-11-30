"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { routing } from "@/i18n/routing";
import { getOwnerContextForWrite } from "@/lib/staff";
import type { WriteRefusal } from "@/lib/demo-write-gate";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS, transactionLimitDetail } from "@/lib/tx-options";
import { moveCategoryIn } from "@/lib/menu-reorder";
import { demoResettingCode, gateRestaurant } from "@/lib/restaurant-lock";
import { CapReached, capsFor } from "@/lib/size-caps";

export type CategoryError =
  | "NOT_ALLOWED"
  | "NAME_EMPTY"
  | "NAME_TOO_LONG"
  | "NAME_TAKEN"
  | "NOT_FOUND"
  | "DEMO_RESETTING"
  | "CATEGORY_LIMIT"
  | WriteRefusal
  | "SERVER_ERROR";

export type CategoryState =
  | { ok: true }
  | { ok: false; error: CategoryError }
  | null;

// The small menu buttons (move a category or a dish, delete, availability): one form each, through
// useActionState (components/menu-action-button.tsx), so every refusal shows next to its button.
export type MenuActionState =
  | { ok: true }
  | { ok: false; error: "NOT_ALLOWED" | "NOT_FOUND" | "SERVER_ERROR" | WriteRefusal }
  | null;

const MAX_NAME = 80;
const clean = (v: FormDataEntryValue | null) => String(v ?? "").trim();
const fail = (error: CategoryError): CategoryState => ({ ok: false, error });
const refresh = () => revalidatePath("/[locale]/kitchen/[slug]/menu", "page");

export async function saveCategory(
  slug: string,
  categoryId: string | null,
  _prev: CategoryState,
  formData: FormData,
): Promise<CategoryState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return fail("NOT_ALLOWED");
  if (staff.status === "refused") return fail(staff.error);

  const name = clean(formData.get("name"));
  if (!name) return fail("NAME_EMPTY");

  const translations: Record<string, string> = {};
  for (const locale of routing.locales) {
    translations[locale] = clean(formData.get(`tr_${locale}`));
  }
  if ([name, ...Object.values(translations)].some((v) => v.length > MAX_NAME)) {
    return fail("NAME_TOO_LONG");
  }

  const restaurantId = staff.restaurant.id;

  try {
    if (categoryId) {
      const existing = await prisma.category.findFirst({
        where: { id: categoryId, restaurantId },
        select: { id: true },
      });
      if (!existing) return fail("NOT_FOUND");
    }

    const clash = await prisma.category.findFirst({
      where: { restaurantId, name, ...(categoryId ? { NOT: { id: categoryId } } : {}) },
      select: { id: true },
    });
    if (clash) return fail("NAME_TAKEN");

    const last = await prisma.category.aggregate({
      where: { restaurantId },
      _max: { sortOrder: true },
    });
    const nextOrder = (last._max.sortOrder ?? 0) + 1;

    await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      // FIRST row lock (lib/restaurant-lock.ts). A CREATE is capped: mode "cap" (FOR NO KEY UPDATE) in
      // EVERY restaurant, so creates of one restaurant serialize and the cap is hard (lock_timeout only in
      // a demo); isDemo is re-read from the locked row. An edit needs "share" only (nothing unless a demo).
      const gate = await gateRestaurant(tx, restaurantId, categoryId ? "share" : "cap", staff.restaurant.isDemo);
      if (!gate) throw new Error("restaurant not found"); // cannot happen for a valid owner: SERVER_ERROR
      if (!categoryId && (await tx.category.count({ where: { restaurantId } })) >= capsFor(gate.isDemo).categories) {
        throw new CapReached("CATEGORY_LIMIT");
      }
      const category = categoryId
        ? await tx.category.update({ where: { id: categoryId }, data: { name } })
        : await tx.category.create({ data: { name, restaurantId, sortOrder: nextOrder } });

      for (const [locale, value] of Object.entries(translations)) {
        if (value) {
          await tx.categoryTranslation.upsert({
            where: { categoryId_locale: { categoryId: category.id, locale } },
            update: { name: value },
            create: { categoryId: category.id, locale, name: value },
          });
        } else {
          await tx.categoryTranslation.deleteMany({
            where: { categoryId: category.id, locale },
          });
        }
      }
    }, STAFF_TX_OPTIONS);

    refresh();
    return { ok: true };
  } catch (error) {
    if (error instanceof CapReached) return fail(error.code as "CATEGORY_LIMIT");
    const resetting = await demoResettingCode(error, restaurantId); // a demo reset is running
    if (resetting) return fail(resetting);
    // An EDIT of a record deleted meanwhile (Prisma P2025, "record to update not found"): NOT_FOUND, not a server error.
    if (categoryId && (error as { code?: string })?.code === "P2025") return fail("NOT_FOUND");
    // Name and code only (plus, for P2028, the limit line): Prisma/pg messages can contain the submitted names.
    const e = error as { name?: string; code?: string };
    console.error("saveCategory failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return fail("SERVER_ERROR");
  }
}

const logged = (label: string, error: unknown): MenuActionState => {
  // Name and code only (plus, for P2028, the limit line): Prisma/pg messages can contain query details.
  const e = error as { name?: string; code?: string };
  console.error(`${label} failed`, { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
  return { ok: false, error: "SERVER_ERROR" };
};

export async function moveCategory(
  slug: string,
  categoryId: string,
  direction: "up" | "down",
): Promise<MenuActionState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  // Constant cost whatever the list length (lib/menu-reorder.ts). A running demo reset: nothing moves.
  try {
    if (await moveCategoryIn(staff.restaurant.id, categoryId, direction, { demo: staff.restaurant.isDemo })) refresh();
    return { ok: true };
  } catch (error) {
    const resetting = await demoResettingCode(error, staff.restaurant.id);
    if (resetting) return { ok: false, error: resetting };
    return logged("moveCategory", error);
  }
}

export async function deleteCategory(slug: string, categoryId: string): Promise<MenuActionState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  try {
    // Only empty categories can be deleted. Translations go with it (cascade). Nothing deleted: the
    // category is gone, or it has dishes again (the page offers delete only for empty ones).
    const { count } = await prisma.category.deleteMany({
      where: { id: categoryId, restaurantId: staff.restaurant.id, items: { none: {} } },
    });
    if (count === 0) return { ok: false, error: "NOT_FOUND" };
    refresh();
    return { ok: true };
  } catch (error) {
    return logged("deleteCategory", error);
  }
}