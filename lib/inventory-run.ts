// The permission wrapper for owner-only server actions (inventory, dish options). Plain module
// (testable without a request): the "use server" files pass it the result of
// getOwnerContext(slug), which is null for anonymous users, non-members, KITCHEN and WAITER
// (lib/owner.ts ownerFrom).
import type { InventoryError } from "@/lib/inventory-core";
import { transactionLimitDetail } from "@/lib/tx-options";
import { demoResettingCode } from "@/lib/restaurant-lock";

type CoreResult<E extends string> = { ok: true; id?: string } | { ok: false; error: E };
export type OwnerState<E extends string> =
  | { ok: true }
  | { ok: false; error: E | "NOT_ALLOWED" | "SERVER_ERROR" | "DEMO_RESETTING" }
  | null;
export type InventoryState = OwnerState<InventoryError>;
type Owner = { restaurant: { id: string; isDemo?: boolean }; user: { id: string } } | null;

export async function runAsOwner<E extends string>(
  owner: Owner,
  action: (ctx: { restaurantId: string; userId: string; isDemo: boolean | undefined }) => Promise<CoreResult<E>>,
  refresh: () => void = () => {},
  label = "owner action",
): Promise<OwnerState<E>> {
  if (!owner) return { ok: false, error: "NOT_ALLOWED" };
  try {
    const result = await action({ restaurantId: owner.restaurant.id, userId: owner.user.id, isDemo: owner.restaurant.isDemo });
    if (result.ok) refresh();
    return result.ok ? { ok: true } : result; // ids stay on the server
  } catch (error) {
    const resetting = await demoResettingCode(error, owner.restaurant.id); // a demo reset is running
    if (resetting) return { ok: false, error: resetting };
    // Name and code only: Prisma/pg messages can contain query details and user input.
    const e = error as { name?: string; code?: string };
    console.error(`${label} failed`, { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
