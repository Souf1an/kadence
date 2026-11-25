// Ingredient cost arithmetic (step 16). PURE: used by restock, waste and consumption (writes),
// by scripts/backfill-costs.ts and by scripts/check-inventory.ts (replay), so all of them compute
// exactly the same numbers. Integers only (BigInt), never floating point.
//
// Units:
// - quantities: THOUSANDTHS of the base unit (g, ml, piece), as everywhere in inventory;
// - average cost: MICRO-centimes (1e-6 centime) per BASE unit. Checked extremes: salt at 1 MAD/kg
//   = 0.1 centime/g = 100,000 micro; saffron at 30 MAD/g = 3,000 centimes/g = 3e9 micro; the
//   largest possible restock price (999,999,999 centimes for 0.001 unit) is about 1e18 micro, below
//   bigint's 9.2e18 and the CHECK bound of 1e18; the smallest (1 centime for 1,000,000 units) is 1.
// - snapshot values: centimes.
//
// Why bigint for values: the allowed extremes overflow int4 (and even Number). The largest average
// (1e18 micro per unit) times the largest movement (1e9 thousandths) is 1e27 micro-centime-
// thousandths = 1e18 centimes; int4 stops at about 2.1e9. Values are stored as bigint, bounded to
// 2^53 - 1 (a safe JavaScript integer); anything larger is out of range (never stored, never
// invented: the movement is refused or rolled back).
//
// Rounding rule: every computation is done exactly in BigInt and rounded HALF UP once, at the end
// (to an integer micro-centime average, or to integer centimes for a snapshot). Inputs are never
// negative here, so half up = floor((TWO + d) / 2d).
//
// Average rule (weighted): heldBefore = max(onHandBefore, 0);
//   newAvg = (heldBefore x oldAvg + costCentimes x 1e9) / (heldBefore + qty)
// (cost x 1e9 converts centimes for `qty` thousandths into micro-centimes x thousandths). If
// heldBefore is 0 or the old average is unknown, newAvg = cost x 1e9 / qty (the restock price).
// A restock without a cost leaves the average unchanged; waste and stocktake never change it.
// A restock cost of 0 is refused at input (COST_INVALID); historical 0-cost rows count as no cost.

// (The TypeScript target has no BigInt literals, so constants use BigInt(...).)
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
export const SCALE = BigInt(1_000_000_000); // micro-centimes per centime (1e6) x thousandths per unit (1e3)
export const MAX_AVG = BigInt("1000000000000000000"); // 1e18, same as the CHECK constraint
export const MAX_VALUE = BigInt(Number.MAX_SAFE_INTEGER); // 2^53 - 1, same as the CHECK constraint
const MICRO = BigInt(1_000_000);

export class CostOutOfRange extends Error {
  constructor() {
    super("cost value outside the allowed range");
    this.name = "CostOutOfRange";
  }
}

// Exact rounding half up of num / den for num >= 0, den > 0.
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  if (num < ZERO || den <= ZERO) throw new RangeError("divRoundHalfUp expects num >= 0 and den > 0");
  return (TWO * num + den) / (TWO * den);
}

// The average after a restock of `qty` thousandths. `cost` null (or 0, historical) = no cost.
export function restockAverage(onHandBefore: bigint, oldAvg: bigint | null, qty: bigint, cost: bigint | null): bigint | null {
  if (cost === null || cost <= ZERO) return oldAvg;
  if (qty <= ZERO) throw new RangeError("restock quantity must be positive");
  const held = onHandBefore > ZERO ? onHandBefore : ZERO;
  const avg = held === ZERO || oldAvg === null
    ? divRoundHalfUp(cost * SCALE, qty)
    : divRoundHalfUp(held * oldAvg + cost * SCALE, held + qty);
  if (avg < ONE || avg > MAX_AVG) throw new CostOutOfRange();
  return avg;
}

// Value of `qty` thousandths (positive) at `avg`, rounded half up to centimes. Unknown avg -> null.
export function snapshotValue(qty: bigint, avg: bigint | null): { valueCentimes: bigint; unitCostMicro: bigint } | null {
  if (avg === null) return null;
  if (qty < ZERO) throw new RangeError("snapshot quantity must be positive");
  const valueCentimes = divRoundHalfUp(qty * avg, SCALE);
  if (valueCentimes > MAX_VALUE) throw new CostOutOfRange();
  return { valueCentimes, unitCostMicro: avg };
}

// Average per DISPLAY unit, in centimes (rounded half up), for the owner's pages.
// baseUnitsPerDisplay: 1 for g/ml/pc, 1000 for kg/l.
export function avgCentimesPer(avgMicro: bigint, baseUnitsPerDisplay: bigint): bigint {
  return divRoundHalfUp(avgMicro * baseUnitsPerDisplay, MICRO);
}

// ---- Replay (backfill and integrity check) ---------------------------------------------------

export type ReplayMovement = {
  id: string;
  type: string;
  delta: bigint;
  costCentimes: number | null;
  valueCentimes: bigint | null;
  unitCostMicro: bigint | null;
};
export type ReplayResult = {
  onHand: bigint;
  avg: bigint | null;
  // Snapshots that do not match the average in force at their moment (ids).
  badSnapshots: string[];
};

// Movements must be in (createdAt, id) order.
export function replay(movements: readonly ReplayMovement[]): ReplayResult {
  let onHand = ZERO;
  let avg: bigint | null = null;
  const badSnapshots: string[] = [];
  for (const m of movements) {
    if (m.type === "RESTOCK") {
      avg = restockAverage(onHand, avg, m.delta, m.costCentimes === null ? null : BigInt(m.costCentimes));
    } else if ((m.type === "CONSUMPTION" || m.type === "WASTE") && m.valueCentimes !== null) {
      // A stored snapshot must use the average in force, and its value must follow from it.
      const expected = avg === null ? null : snapshotValue(-m.delta, avg);
      if (!expected || expected.unitCostMicro !== m.unitCostMicro || expected.valueCentimes !== m.valueCentimes) {
        badSnapshots.push(m.id);
      }
    }
    onHand += m.delta;
  }
  return { onHand, avg, badSnapshots };
}
