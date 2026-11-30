"use server";

// Server action behind the board's advance button. Authorization and the double-tap guard live
// in lib/advance-order-core.ts (testable); this wrapper only reads the session and refreshes.
import { revalidatePath } from "next/cache";
import { getStaffContextForWrite } from "@/lib/staff";
import { advanceOrderAs, type AdvanceResult } from "@/lib/advance-order-core";
import { transactionLimitDetail } from "@/lib/tx-options";

export async function advanceOrder(slug: string, orderId: string, from: string): Promise<AdvanceResult> {
  if (typeof slug !== "string") return { ok: false, error: "NOT_ALLOWED" };
  try {
    // The write hook (lib/staff.ts): membership, then in a demo the throttle and the reset check.
    const staff = await getStaffContextForWrite(slug);
    if (staff.status === "refused") return { ok: false, error: staff.error === "DEMO_RESTRICTED" ? "NOT_ALLOWED" : staff.error };
    const result = await advanceOrderAs(staff, orderId, from);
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
