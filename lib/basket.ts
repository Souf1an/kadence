// The customer's basket on their own phone: kept in sessionStorage for this restaurant and table, checked
// against the current menu, and sent so that a lost answer can never become a second order. Browser code
// with no React and no database (scripts/test-basket.ts runs it in Node).
import type { MenuDish } from "@/components/menu-with-cart";

// name and unitPrice are what the customer last saw.
export type BasketLine = { key: string; dishId: string; choiceIds: string[]; note: string | null; quantity: number; name: string; unitPrice: number };
// unresolved: sent, and no certain answer yet. The basket is locked, so "Try again" sends exactly the same.
export type Attempt = { requestKey: string; signature: string; unresolved: boolean };
export type BasketChange = { kind: "removed"; name: string } | { kind: "price"; name: string; from: number; to: number };
export type Basket = { lines: BasketLine[]; attempt: Attempt | null; changes: BasketChange[] };

export const SEND_TIMEOUT_MS = 15_000;
export const BASKET_KEEP_MS = 2 * 60 * 60_000;
export const basketStorageKey = (slug: string, tableCode: string) => `kadence-basket:${slug}:${tableCode}`;

export const signature = (lines: BasketLine[]) => JSON.stringify(lines.map((l) => [l.dishId, l.choiceIds, l.note, l.quantity]));

// Not crypto.randomUUID: that one only exists on HTTPS.
export const newRequestKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

export function loadBasket(key: string, now = Date.now()): Basket | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as (Basket & { at: number }) | null;
    if (!saved || !Array.isArray(saved.lines) || !Array.isArray(saved.changes) || now - saved.at >= BASKET_KEEP_MS) return null;
    return { lines: saved.lines, attempt: saved.attempt, changes: saved.changes };
  } catch {
    return null;
  }
}

export function saveBasket(key: string, basket: Basket) {
  try {
    if (basket.lines.length === 0 && basket.changes.length === 0) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ ...basket, at: Date.now() }));
  } catch {
    // Storage blocked or full: the basket then lives in page memory only.
  }
}

// The basket against the menu as it is now. A line that can no longer be ordered as chosen is removed, a
// moved price is updated, and both are reported. Returns the SAME array when nothing differs.
export function reconcile(lines: BasketLine[], dishes: Map<string, MenuDish>): { lines: BasketLine[]; changes: BasketChange[] } {
  const changes: BasketChange[] = [];
  let same = true;
  const next: BasketLine[] = [];
  for (const line of lines) {
    const dish = dishes.get(line.dishId);
    const chosen = dish?.groups.flatMap((g) => g.choices.filter((c) => line.choiceIds.includes(c.id)).map((c) => ({ group: g.id, choice: c }))) ?? [];
    const gone =
      !dish ||
      !dish.orderable ||
      chosen.length !== line.choiceIds.length ||
      chosen.some((c) => !c.choice.isAvailable) ||
      dish.groups.some((g) => g.required && !chosen.some((c) => c.group === g.id));
    if (gone) {
      changes.push({ kind: "removed", name: dish?.name ?? line.name });
      same = false;
      continue;
    }
    const unitPrice = dish.price + chosen.reduce((sum, c) => sum + c.choice.priceDelta, 0);
    if (unitPrice !== line.unitPrice) changes.push({ kind: "price", name: dish.name, from: line.unitPrice, to: unitPrice });
    if (unitPrice !== line.unitPrice || dish.name !== line.name) {
      same = false;
      next.push({ ...line, unitPrice, name: dish.name });
    } else next.push(line);
  }
  return { lines: same ? lines : next, changes };
}

export type SendOutcome = { kind: "sent"; orderId: string } | { kind: "refused"; error: string } | { kind: "unknown" };

// "refused" only when the server says so: then no order exists. No answer, a late one, a server error or
// anything unreadable is "unknown".
export async function sendOrder(body: object, timeoutMs = SEND_TIMEOUT_MS): Promise<SendOutcome> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch("/api/r/place-order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: abort.signal });
    if (!res.ok) return { kind: "unknown" };
    const result = (await res.json()) as { ok?: unknown; orderId?: unknown; error?: unknown };
    if (result.ok === true && typeof result.orderId === "string") return { kind: "sent", orderId: result.orderId };
    if (result.ok === false && typeof result.error === "string" && result.error !== "SERVER_ERROR") return { kind: "refused", error: result.error };
    return { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}
