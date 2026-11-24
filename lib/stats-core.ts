// Sales statistics, database layer. NOT "use server": these functions trust the
// restaurantId they are given, so only call them after an authorization check (the Stats
// page checks OWNER first; see lib/stats-access.ts). Every query is scoped by restaurantId.
//
// Definitions:
// - SALES = value of SERVED orders: SUM(unitPrice x quantity) of their items, in centimes.
//   There are no payments in this app, so this is never called revenue or income.
// - PENDING, PREPARING and READY orders are "in progress" (shown separately, right now,
//   independent of the selected range). CANCELLED orders are never counted.
// - An order belongs to the local calendar day (and hour) of its createdAt in
//   RESTAURANT_TIME_ZONE. "createdAt" is a timestamp WITHOUT time zone holding UTC, so it is
//   converted with ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE <zone>. Range boundaries are
//   local midnights converted to UTC by the same database rules, so buckets and boundaries
//   always agree (the database's tz data is current; Node's may not be).
// - Names are the default-language base names (as on kitchen tickets). Dishes are grouped by
//   menuItemId (so a renamed dish merges under its CURRENT name); lines whose dish was deleted
//   (menuItemId null) are grouped by the name copied at sale time. Categories are the dish's
//   CURRENT category; lines of deleted dishes form the "unknown" category bucket.
//
// Only $queryRaw tagged templates (parameterized). Postgres SUM/COUNT return bigint (or numeric),
// so every aggregate is cast to bigint in SQL and converted with toSafeNumber: no BigInt ever
// leaves this module. recipeNotes and table codes are never selected.
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { LocalDate, Period, ResolvedRange } from "@/lib/stats-range";
import { RESTAURANT_TIME_ZONE } from "@/lib/time-zone";

const TZ = RESTAURANT_TIME_ZONE;

// ---- Conversions --------------------------------------------------------------------------

export function toSafeNumber(value: unknown, label = "value"): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "bigint") {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error(`stats: ${label} is outside the safe integer range`);
    }
    return Number(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`stats: ${label} is not a safe integer`);
    return value;
  }
  throw new Error(`stats: unexpected ${typeof value} for ${label}`);
}

// ---- SQL fragments ----------------------------------------------------------------------------

// Local midnight of a local calendar date, as a UTC timestamp comparable with "createdAt".
const utcMidnight = (date: LocalDate) =>
  Prisma.sql`((${date}::date)::timestamp AT TIME ZONE ${TZ}) AT TIME ZONE 'UTC'`;

// The order's local wall-clock time in the restaurant time zone.
const localCreatedAt = Prisma.sql`((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})`;

const lineAmount = Prisma.sql`(oi."unitPrice"::bigint * oi."quantity")`;

// Served orders of one restaurant whose createdAt falls in [start, end) local days.
// Uses the Order(restaurantId, status, createdAt) index.
const servedIn = (restaurantId: string, p: Period) => Prisma.sql`
  o."restaurantId" = ${restaurantId}
  AND o."status" = 'SERVED'
  AND o."createdAt" >= ${utcMidnight(p.start)}
  AND o."createdAt" <  ${utcMidnight(p.end)}`;

// ---- Queries (exported as Prisma.Sql so the test can EXPLAIN exactly what the page runs) ----

export const statsSql = {
  today: () => Prisma.sql`SELECT to_char((now() AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS today`,

  totals: (restaurantId: string, p: Period) => Prisma.sql`
    SELECT COUNT(DISTINCT o."id")::bigint                AS orders,
           COALESCE(SUM(${lineAmount}), 0)::bigint       AS sales,
           COALESCE(SUM(oi."quantity"), 0)::bigint       AS items
    FROM "Order" o
    LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
    WHERE ${servedIn(restaurantId, p)}`,

  inProgress: (restaurantId: string) => Prisma.sql`
    SELECT COUNT(DISTINCT o."id")::bigint          AS orders,
           COALESCE(SUM(${lineAmount}), 0)::bigint AS value
    FROM "Order" o
    LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
    WHERE o."restaurantId" = ${restaurantId}
      AND o."status" IN ('PENDING', 'PREPARING', 'READY')`,

  salesByDay: (restaurantId: string, p: Period) => Prisma.sql`
    WITH days AS (
      SELECT d::date AS day
      FROM generate_series(${p.start}::date, ${p.end}::date - 1, interval '1 day') AS d
    ), agg AS (
      SELECT ${localCreatedAt}::date                AS day,
             COUNT(DISTINCT o."id")::bigint          AS orders,
             COALESCE(SUM(${lineAmount}), 0)::bigint AS sales
      FROM "Order" o
      LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
      WHERE ${servedIn(restaurantId, p)}
      GROUP BY 1
    )
    SELECT to_char(days.day, 'YYYY-MM-DD')    AS day,
           COALESCE(agg.orders, 0)::bigint   AS orders,
           COALESCE(agg.sales, 0)::bigint    AS sales
    FROM days LEFT JOIN agg ON agg.day = days.day
    ORDER BY days.day`,

  ordersByHour: (restaurantId: string, p: Period) => Prisma.sql`
    WITH hours AS (SELECT generate_series(0, 23) AS hour),
    agg AS (
      SELECT EXTRACT(HOUR FROM ${localCreatedAt})::int AS hour, COUNT(*)::bigint AS orders
      FROM "Order" o
      WHERE ${servedIn(restaurantId, p)}
      GROUP BY 1
    )
    SELECT hours.hour AS hour, COALESCE(agg.orders, 0)::bigint AS orders
    FROM hours LEFT JOIN agg ON agg.hour = hours.hour
    ORDER BY hours.hour`,

  topDishes: (restaurantId: string, p: Period) => Prisma.sql`
    WITH lines AS (
      SELECT oi."menuItemId" AS mid, oi."name" AS copied, oi."quantity" AS qty, ${lineAmount} AS amount
      FROM "Order" o
      JOIN "OrderItem" oi ON oi."orderId" = o."id"
      WHERE ${servedIn(restaurantId, p)}
    ), grouped AS (
      SELECT mid,
             MAX(copied)              AS copied,
             SUM(qty)::bigint         AS qty,
             SUM(amount)::bigint      AS sales
      FROM lines
      GROUP BY mid, CASE WHEN mid IS NULL THEN copied END
    )
    SELECT COALESCE(mi."name", g.copied) AS name,
           (mi."id" IS NULL)             AS removed,
           g.qty                         AS qty,
           g.sales                       AS sales
    FROM grouped g
    LEFT JOIN "MenuItem" mi ON mi."id" = g.mid AND mi."restaurantId" = ${restaurantId}
    ORDER BY g.qty DESC, g.sales DESC, name ASC
    LIMIT 10`,

  salesByCategory: (restaurantId: string, p: Period) => Prisma.sql`
    WITH lines AS (
      SELECT oi."menuItemId" AS mid, oi."quantity" AS qty, ${lineAmount} AS amount
      FROM "Order" o
      JOIN "OrderItem" oi ON oi."orderId" = o."id"
      WHERE ${servedIn(restaurantId, p)}
    )
    SELECT c."id"                 AS id,
           c."name"               AS name,
           SUM(l.qty)::bigint     AS qty,
           SUM(l.amount)::bigint  AS sales
    FROM lines l
    LEFT JOIN "MenuItem" mi ON mi."id" = l.mid AND mi."restaurantId" = ${restaurantId}
    LEFT JOIN "Category" c  ON c."id" = mi."categoryId" AND c."restaurantId" = ${restaurantId}
    GROUP BY c."id", c."name"
    ORDER BY sales DESC, c."name" ASC NULLS LAST`,

  salesByTable: (restaurantId: string, p: Period) => Prisma.sql`
    SELECT t."number"                               AS number,
           COUNT(DISTINCT o."id")::bigint            AS orders,
           COALESCE(SUM(${lineAmount}), 0)::bigint   AS sales
    FROM "Order" o
    JOIN "DiningTable" t ON t."id" = o."tableId" AND t."restaurantId" = ${restaurantId}
    LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
    WHERE ${servedIn(restaurantId, p)}
    GROUP BY t."id", t."number"
    ORDER BY sales DESC, t."number" ASC
    LIMIT 10`,
};

// ---- Result types (plain, serializable) ------------------------------------------------------

export type Totals = { sales: number; orders: number; items: number; averageOrder: number };
export type Kpis = { current: Totals; previous: Totals; inProgress: { orders: number; value: number } };
export type DayPoint = { day: LocalDate; orders: number; sales: number };
export type HourPoint = { hour: number; orders: number };
export type DishRow = { name: string; removed: boolean; quantity: number; sales: number };
export type CategoryRow = { name: string | null; unknown: boolean; quantity: number; sales: number; share: number };
export type TableRow = { number: number; orders: number; sales: number };

// ---- Runners ------------------------------------------------------------------------------------

// Today's date in the restaurant time zone, according to the DATABASE's clock and tz rules.
export async function getLocalToday(): Promise<LocalDate> {
  const rows = await prisma.$queryRaw<{ today: string }[]>(statsSql.today());
  return rows[0].today;
}

async function getTotals(restaurantId: string, p: Period): Promise<Totals> {
  const [row] = await prisma.$queryRaw<{ orders: bigint; sales: bigint; items: bigint }[]>(
    statsSql.totals(restaurantId, p),
  );
  const orders = toSafeNumber(row?.orders, "orders");
  const sales = toSafeNumber(row?.sales, "sales");
  return {
    sales,
    orders,
    items: toSafeNumber(row?.items, "items"),
    averageOrder: orders > 0 ? Math.round(sales / orders) : 0,
  };
}

export async function getKpis(restaurantId: string, range: ResolvedRange): Promise<Kpis> {
  const [current, previous, progress] = await Promise.all([
    getTotals(restaurantId, range.current),
    getTotals(restaurantId, range.previous),
    prisma.$queryRaw<{ orders: bigint; value: bigint }[]>(statsSql.inProgress(restaurantId)),
  ]);
  return {
    current,
    previous,
    inProgress: {
      orders: toSafeNumber(progress[0]?.orders, "in-progress orders"),
      value: toSafeNumber(progress[0]?.value, "in-progress value"),
    },
  };
}

export async function getSalesByDay(restaurantId: string, range: ResolvedRange): Promise<DayPoint[]> {
  const rows = await prisma.$queryRaw<{ day: string; orders: bigint; sales: bigint }[]>(
    statsSql.salesByDay(restaurantId, range.current),
  );
  return rows.map((r) => ({ day: r.day, orders: toSafeNumber(r.orders, "orders"), sales: toSafeNumber(r.sales, "sales") }));
}

export async function getOrdersByHour(restaurantId: string, range: ResolvedRange): Promise<HourPoint[]> {
  const rows = await prisma.$queryRaw<{ hour: number; orders: bigint }[]>(
    statsSql.ordersByHour(restaurantId, range.current),
  );
  return rows.map((r) => ({ hour: toSafeNumber(r.hour, "hour"), orders: toSafeNumber(r.orders, "orders") }));
}

export async function getTopDishes(restaurantId: string, range: ResolvedRange): Promise<DishRow[]> {
  const rows = await prisma.$queryRaw<{ name: string; removed: boolean; qty: bigint; sales: bigint }[]>(
    statsSql.topDishes(restaurantId, range.current),
  );
  return rows.map((r) => ({
    name: r.name,
    removed: r.removed,
    quantity: toSafeNumber(r.qty, "quantity"),
    sales: toSafeNumber(r.sales, "sales"),
  }));
}

export async function getSalesByCategory(restaurantId: string, range: ResolvedRange): Promise<CategoryRow[]> {
  const rows = await prisma.$queryRaw<{ id: string | null; name: string | null; qty: bigint; sales: bigint }[]>(
    statsSql.salesByCategory(restaurantId, range.current),
  );
  const parsed = rows.map((r) => ({
    name: r.id === null ? null : r.name,
    unknown: r.id === null,
    quantity: toSafeNumber(r.qty, "quantity"),
    sales: toSafeNumber(r.sales, "sales"),
  }));
  const total = parsed.reduce((sum, r) => sum + r.sales, 0);
  return parsed.map((r) => ({ ...r, share: total > 0 ? r.sales / total : 0 }));
}

export async function getSalesByTable(restaurantId: string, range: ResolvedRange): Promise<TableRow[]> {
  const rows = await prisma.$queryRaw<{ number: number; orders: bigint; sales: bigint }[]>(
    statsSql.salesByTable(restaurantId, range.current),
  );
  return rows.map((r) => ({
    number: toSafeNumber(r.number, "table number"),
    orders: toSafeNumber(r.orders, "orders"),
    sales: toSafeNumber(r.sales, "sales"),
  }));
}

export type StatsDashboard = {
  kpis: Kpis;
  byDay: DayPoint[];
  byHour: HourPoint[];
  topDishes: DishRow[];
  byCategory: CategoryRow[];
  byTable: TableRow[];
};

export async function getStatsDashboard(restaurantId: string, range: ResolvedRange): Promise<StatsDashboard> {
  const [kpis, byDay, byHour, topDishes, byCategory, byTable] = await Promise.all([
    getKpis(restaurantId, range),
    getSalesByDay(restaurantId, range),
    getOrdersByHour(restaurantId, range),
    getTopDishes(restaurantId, range),
    getSalesByCategory(restaurantId, range),
    getSalesByTable(restaurantId, range),
  ]);
  return { kpis, byDay, byHour, topDishes, byCategory, byTable };
}
