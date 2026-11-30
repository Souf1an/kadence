// Which foreign-key failures of an order insert mean "something ordered was removed meanwhile": the dish
// or a chosen option was deleted between placeOrder's read and its insert. Matched by constraint name;
// every other foreign key (the order itself, its table, its restaurant) stays an ordinary error.
const REMOVED_ITEM_KEYS = new Set(["OrderItem_menuItemId_fkey", "OrderItemChoice_optionChoiceId_fkey"]);

type ForeignKeyError = { code?: unknown; meta?: { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } };

export function isRemovedItemError(error: unknown): boolean {
  const e = (error ?? {}) as ForeignKeyError;
  const index = e.meta?.driverAdapterError?.cause?.constraint?.index;
  return e.code === "P2003" && typeof index === "string" && REMOVED_ITEM_KEYS.has(index);
}
