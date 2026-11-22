export const NEXT = {
  PENDING: "PREPARING",
  PREPARING: "READY",
  READY: "SERVED",
} as const;

export const CAN_ADVANCE = {
  OWNER: ["PENDING", "PREPARING", "READY"],
  KITCHEN: ["PENDING", "PREPARING"],
  WAITER: ["READY"],
} as const;

export function canAdvance(role: keyof typeof CAN_ADVANCE, from: string) {
  return (CAN_ADVANCE[role] as readonly string[]).includes(from);
}

// Private recipe notes: owners and kitchen staff only. Waiters never load them.
export const RECIPE_ROLES = ["OWNER", "KITCHEN"] as const;

export function canSeeRecipes(role: string) {
  return (RECIPE_ROLES as readonly string[]).includes(role);
}
