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
import { transactionLimitDetail } from "@/lib/tx-options";
import { demoResettingCode } from "@/lib/restaurant-lock";

export type TableState = { ok: true } | { ok: false; error: TableError | "NOT_ALLOWED" } | null;

const NOT_ALLOWED: TableState = { ok: false, error: "NOT_ALLOWED" };
const DEMO_RESTRICTED: TableState = { ok: false, error: "DEMO_RESTRICTED" };

function refresh() {
  revalidatePath("/[locale]/kitchen/[slug]/tables", "page");
  revalidatePath("/[locale]/kitchen/[slug]/tables/print", "page");
}

// Strict: only 1-3 plain digits count as a number ("7.5", "1e2", "" are rejected).
function parseSmallInt(value: FormDataEntryValue | null): number | null {
  const s = String(value ?? "").trim();
  return /^\d{1,3}$/.test(s) ? Number(s) : null;
}

async function run(slug: string, action: (restaurantId: string, isDemo: boolean) => Promise<TableState>, demoRestricted = false) {
  const staff = await getOwnerContext(slug);
  if (!staff) return NOT_ALLOWED;
  // Checked here too (the core checks again from the restaurant row).
  if (demoRestricted && staff.restaurant.isDemo) return DEMO_RESTRICTED;
  try {
    const result = await action(staff.restaurant.id, staff.restaurant.isDemo);
    if (result?.ok) refresh();
    return result;
  } catch (error) {
    const resetting = await demoResettingCode(error, staff.restaurant.id); // a demo reset is running
    if (resetting) return { ok: false, error: resetting } as const;
    // Name and code only: Prisma/pg messages can contain query details.
    const e = error as { name?: string; code?: string };
    console.error("table action failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return { ok: false, error: "SERVER_ERROR" } as const;
  }
}

export async function addTableAction(slug: string, _prev: TableState, formData: FormData) {
  return run(slug, (restaurantId, isDemo) => addTable(restaurantId, parseSmallInt(formData.get("number")), undefined, { demo: isDemo }));
}

export async function addTablesAction(slug: string, _prev: TableState, formData: FormData) {
  return run(slug, (restaurantId, isDemo) => addTables(restaurantId, parseSmallInt(formData.get("count")), undefined, { demo: isDemo }));
}

export async function regenerateCodeAction(slug: string, tableId: string) {
  return run(slug, (restaurantId) => regenerateCode(restaurantId, tableId), true);
}

export async function deleteTableAction(slug: string, tableId: string) {
  return run(slug, (restaurantId) => deleteTable(restaurantId, tableId), true);
}
