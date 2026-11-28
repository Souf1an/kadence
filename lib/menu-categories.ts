"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { routing } from "@/i18n/routing";
import { getOwnerContext } from "@/lib/staff";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS, transactionLimitDetail } from "@/lib/tx-options";

export type CategoryError =
  | "NOT_ALLOWED"
  | "NAME_EMPTY"
  | "NAME_TOO_LONG"
  | "NAME_TAKEN"
  | "NOT_FOUND"
  | "SERVER_ERROR";

export type CategoryState =
  | { ok: true }
  | { ok: false; error: CategoryError }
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
  const staff = await getOwnerContext(slug);
  if (!staff) return fail("NOT_ALLOWED");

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
    // Name and code only (plus, for P2028, the limit line): Prisma/pg messages can contain the submitted names.
    const e = error as { name?: string; code?: string };
    console.error("saveCategory failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return fail("SERVER_ERROR");
  }
}

export async function moveCategory(
  slug: string,
  categoryId: string,
  direction: "up" | "down",
): Promise<void> {
  const staff = await getOwnerContext(slug);
  if (!staff) return;

  const list = await prisma.category.findMany({
    where: { restaurantId: staff.restaurant.id },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true },
  });

  const from = list.findIndex((c) => c.id === categoryId);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= list.length) return;

  [list[from], list[to]] = [list[to], list[from]];

  await prisma.$transaction(
    list.map((c, index) =>
      prisma.category.update({ where: { id: c.id }, data: { sortOrder: index } }),
    ),
    STAFF_TX_OPTIONS,
  );
  refresh();
}

export async function deleteCategory(slug: string, categoryId: string): Promise<void> {
  const staff = await getOwnerContext(slug);
  if (!staff) return;

  // Only empty categories can be deleted. Translations go with it (cascade).
  await prisma.category.deleteMany({
    where: { id: categoryId, restaurantId: staff.restaurant.id, items: { none: {} } },
  });
  refresh();
}