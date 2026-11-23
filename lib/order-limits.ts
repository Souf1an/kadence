// Abuse limits for public ordering (placeOrder). Enforced by counting rows in the
// database, so they hold across server instances. They are soft: two exactly
// simultaneous requests can slightly exceed a cap. Every window is time-bounded,
// so a forgotten order never blocks a table forever.

const MINUTE_MS = 60 * 1000;

// One hour, for the rolling per-table window.
export const HOUR_MS = 60 * MINUTE_MS;

// Only PENDING orders created this recently count toward the pending caps.
export const PENDING_WINDOW_MS = 2 * HOUR_MS;

// Sum of all quantities in a single order.
export const MAX_TOTAL_QUANTITY = 60;

// PENDING orders (kitchen has not started) for one table within PENDING_WINDOW_MS.
export const MAX_PENDING_PER_TABLE = 3;

// Orders of any status for one table in the last HOUR_MS (rolling).
export const MAX_ORDERS_PER_TABLE_PER_HOUR = 10;

// PENDING orders for the whole restaurant within PENDING_WINDOW_MS.
export const MAX_PENDING_PER_RESTAURANT = 40;
