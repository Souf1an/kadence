"use server";

// Server action behind the board's advance button. Authorization and the double-tap guard live
// in lib/advance-order-core.ts (testable); this wrapper only reads the session and refreshes.
import { revalidatePath } from "next/cache";
import { getStaffContext } from "@/lib/staff";
import { advanceOrderAs, type AdvanceResult } from "@/lib/advance-order-core";
import { transactionLimitDetail } from "@/lib/tx-options";

export async function advanceOrder(slug: string, orderId: string, from: string): Promise<AdvanceResult> {
  if (typeof slug !== "string") return { ok: false, error: "NOT_ALLOWED" };
  try {
    const result = await advanceOrderAs(await getStaffContext(slug), orderId, from);
    if (result.ok) {
      revalidatePath("/[locale]/kitchen/[slug]", "page");
      revalidatePath("/[locale]/kitchen/[slug]/inventory", "page"); // stock changed when preparation started
    }
    return result;
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("advanceOrder failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
