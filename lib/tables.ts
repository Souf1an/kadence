"use server";

// Table management server actions: owner check, then the database layer in
// lib/tables-core.ts with the owner's own restaurantId. Errors are codes.
import { revalidatePath } from "next/cache";
import { getOwnerContext } from "@/lib/staff";
import {
  addTable,
  addTables,
  deleteTable,
  regenerateCode,
  type TableError,
} from "@/lib/tables-core";

export type TableState = { ok: true } | { ok: false; error: TableError | "NOT_ALLOWED" } | null;

const NOT_ALLOWED: TableState = { ok: false, error: "NOT_ALLOWED" };

function refresh() {
  revalidatePath("/[locale]/kitchen/[slug]/tables", "page");
  revalidatePath("/[locale]/kitchen/[slug]/tables/print", "page");
}

// Strict: only 1-3 plain digits count as a number ("7.5", "1e2", "" are rejected).
function parseSmallInt(value: FormDataEntryValue | null): number | null {
  const s = String(value ?? "").trim();
  return /^\d{1,3}$/.test(s) ? Number(s) : null;
}

async function run(slug: string, action: (restaurantId: string) => Promise<TableState>) {
  const staff = await getOwnerContext(slug);
  if (!staff) return NOT_ALLOWED;
  try {
    const result = await action(staff.restaurant.id);
    if (result?.ok) refresh();
    return result;
  } catch (error) {
    console.error("table action failed", error);
    return { ok: false, error: "SERVER_ERROR" } as const;
  }
}

export async function addTableAction(slug: string, _prev: TableState, formData: FormData) {
  return run(slug, (restaurantId) => addTable(restaurantId, parseSmallInt(formData.get("number"))));
}

export async function addTablesAction(slug: string, _prev: TableState, formData: FormData) {
  return run(slug, (restaurantId) => addTables(restaurantId, parseSmallInt(formData.get("count"))));
}

export async function regenerateCodeAction(slug: string, tableId: string) {
  return run(slug, (restaurantId) => regenerateCode(restaurantId, tableId));
}

export async function deleteTableAction(slug: string, tableId: string) {
  return run(slug, (restaurantId) => deleteTable(restaurantId, tableId));
}
