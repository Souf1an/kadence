// The permission wrapper for inventory server actions. Plain module (testable without a
// request): lib/inventory.ts passes it the result of getOwnerContext(slug), which is null for
// anonymous users, non-members, KITCHEN and WAITER (lib/owner.ts ownerFrom).
import type { InventoryResult } from "@/lib/inventory-core";

export type InventoryState = InventoryResult | { ok: false; error: "NOT_ALLOWED" | "SERVER_ERROR" } | null;
type Owner = { restaurant: { id: string }; user: { id: string } } | null;

export async function runAsOwner(
  owner: Owner,
  action: (ctx: { restaurantId: string; userId: string }) => Promise<InventoryResult>,
  refresh: () => void = () => {},
): Promise<InventoryState> {
  if (!owner) return { ok: false, error: "NOT_ALLOWED" };
  try {
    const result = await action({ restaurantId: owner.restaurant.id, userId: owner.user.id });
    if (result.ok) refresh();
    return result.ok ? { ok: true } : result; // ids stay on the server
  } catch (error) {
    // Name and code only (Prisma/pg messages can contain query details).
    const e = error as { name?: string; code?: string };
    console.error("inventory action failed", { name: e?.name, code: e?.code });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
