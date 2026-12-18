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
//
// Costs (step 16, OWNER only, like everything here):
// - COST OF GOODS = SUM(valueCentimes) of the CONSUMPTION movements of SERVED orders in the range
//   whose costComplete IS TRUE (set when preparation started: every line had a live dish with a
//   base recipe, live chosen choices, and known costs for every ingredient). Margin = sales of
//   those orders minus their cost of goods. COVERAGE = sales of cost-complete orders / all sales.
//   Orders with costComplete FALSE or NULL are counted separately; their costs are never guessed.
// - WASTE = WASTE movements created in the range (same local-day rules), value where known.
// - Dish profitability is an ESTIMATE: CURRENT recipes at CURRENT average costs (unknown when any
//   piece is unknown, never skipped). Period totals above are exact (stored snapshots).
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { LocalDate, Period, ResolvedRange } from "@/lib/stats-range";
import { RESTAURANT_TIME_ZONE } from "@/lib/time-zone";
import { divRoundHalfUp, SCALE } from "@/lib/cost-math";
import { TEMPO_BUDGET_MIN } from "@/lib/tempo";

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

// Stock movements of one restaurant created in [start, end) local days (same boundary rules).
const movementsIn = (restaurantId: string, p: Period) => Prisma.sql`
  m."restaurantId" = ${restaurantId}
  AND m."createdAt" >= ${utcMidnight(p.start)}
  AND m."createdAt" <  ${utcMidnight(p.end)}`;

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
    SELECT g.mid                         AS id,
           COALESCE(mi."name", g.copied) AS name,
           (mi."id" IS NULL)             AS removed,
           mi."thumbUrl"                 AS thumb,
           g.qty                         AS qty,
           g.sales                       AS sales
    FROM grouped g
    LEFT JOIN "MenuItem" mi ON mi."id" = g.mid AND mi."restaurantId" = ${restaurantId}
    ORDER BY g.qty DESC, g.sales DESC, name ASC
    LIMIT 10`,

  // On tempo (Sales, Dec 10): served orders of the period whose time from placed to served
  // (statusChangedAt, set by every status write; the last one is SERVED) is within budgetMin minutes.
  // A served order with no statusChangedAt (served before the column existed) is not timed.
  onTempo: (restaurantId: string, p: Period, budgetMin: number) => Prisma.sql`
    SELECT COUNT(o."statusChangedAt")::bigint AS timed,
           COUNT(*) FILTER (WHERE o."statusChangedAt" - o."createdAt" <= make_interval(mins => ${budgetMin}::int))::bigint AS on_tempo
    FROM "Order" o
    WHERE ${servedIn(restaurantId, p)}`,

  // Recent orders of the period, any status (newest first): table, time, item count, value, status.
  // No order reference (owner, Dec 8: none is shown anywhere).
  recentOrders: (restaurantId: string, p: Period, limit: number) => Prisma.sql`
    SELECT o."id"                                    AS id,
           o."status"::text                          AS status,
           o."createdAt"                             AS "createdAt",
           t."number"                                AS "table",
           COALESCE(SUM(oi."quantity"), 0)::bigint   AS items,
           COALESCE(SUM(${lineAmount}), 0)::bigint   AS total
    FROM "Order" o
    JOIN "DiningTable" t ON t."id" = o."tableId" AND t."restaurantId" = ${restaurantId}
    LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
    WHERE o."restaurantId" = ${restaurantId}
      AND o."createdAt" >= ${utcMidnight(p.start)}
      AND o."createdAt" <  ${utcMidnight(p.end)}
    GROUP BY o."id", o."status", o."createdAt", t."number"
    ORDER BY o."createdAt" DESC, o."id" DESC
    LIMIT ${limit}`,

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

  costs: (restaurantId: string, p: Period) => Prisma.sql`
    WITH ord AS (
      SELECT o."id", o."costComplete" AS complete, COALESCE(SUM(${lineAmount}), 0)::bigint AS sales
      FROM "Order" o
      LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
      WHERE ${servedIn(restaurantId, p)}
      GROUP BY o."id", o."costComplete"
    ), cogs AS (
      SELECT m."orderId", SUM(m."valueCentimes")::bigint AS cost
      FROM "StockMovement" m
      JOIN ord ON ord."id" = m."orderId" AND ord.complete IS TRUE
      WHERE m."restaurantId" = ${restaurantId} AND m."type" = 'CONSUMPTION'
      GROUP BY m."orderId"
    )
    SELECT COUNT(*)::bigint                                                     AS orders,
           COALESCE(SUM(ord.sales), 0)::bigint                                  AS sales,
           COUNT(*) FILTER (WHERE ord.complete IS TRUE)::bigint                 AS complete_orders,
           COALESCE(SUM(ord.sales) FILTER (WHERE ord.complete IS TRUE), 0)::bigint AS complete_sales,
           COALESCE(SUM(cogs.cost), 0)::bigint                                  AS cogs,
           COUNT(*) FILTER (WHERE ord.complete IS FALSE)::bigint                AS incomplete_orders,
           COUNT(*) FILTER (WHERE ord.complete IS NULL)::bigint                 AS untracked_orders
    FROM ord LEFT JOIN cogs ON cogs."orderId" = ord."id"`,

  waste: (restaurantId: string, p: Period) => Prisma.sql`
    SELECT COUNT(*)::bigint                                           AS movements,
           COUNT(*) FILTER (WHERE m."valueCentimes" IS NULL)::bigint  AS unknown,
           COALESCE(SUM(m."valueCentimes"), 0)::bigint                AS value
    FROM "StockMovement" m
    WHERE ${movementsIn(restaurantId, p)} AND m."type" = 'WASTE'`,

  wasteTop: (restaurantId: string, p: Period) => Prisma.sql`
    SELECT i."name"                                                   AS name,
           i."displayUnit"::text                                      AS unit,
           SUM(-m."delta")::bigint                                    AS qty,
           COALESCE(SUM(m."valueCentimes"), 0)::bigint                AS value,
           COUNT(*) FILTER (WHERE m."valueCentimes" IS NULL)::bigint  AS unknown
    FROM "StockMovement" m
    JOIN "Ingredient" i ON i."id" = m."ingredientId" AND i."restaurantId" = ${restaurantId}
    WHERE ${movementsIn(restaurantId, p)} AND m."type" = 'WASTE'
    GROUP BY i."id", i."name", i."displayUnit"
    ORDER BY value DESC, qty DESC, name ASC
    LIMIT 10`,

  // Sold lines grouped by dish and SET of chosen choices ('-' marks a deleted choice).
  dishLines: (restaurantId: string, p: Period) => Prisma.sql`
    WITH lines AS (
      SELECT oi."menuItemId" AS mid, oi."name" AS copied, oi."quantity" AS qty, ${lineAmount} AS amount,
             COALESCE((SELECT string_agg(COALESCE(c."optionChoiceId", '-'), ',' ORDER BY COALESCE(c."optionChoiceId", '-'))
                       FROM "OrderItemChoice" c WHERE c."orderItemId" = oi."id"), '') AS choices
      FROM "Order" o
      JOIN "OrderItem" oi ON oi."orderId" = o."id"
      WHERE ${servedIn(restaurantId, p)}
    )
    SELECT l.mid, MAX(l.copied) AS copied, l.choices, SUM(l.qty)::bigint AS qty, SUM(l.amount)::bigint AS sales,
           (mi."id" IS NOT NULL) AS live, MAX(mi."name") AS current
    FROM lines l
    LEFT JOIN "MenuItem" mi ON mi."id" = l.mid AND mi."restaurantId" = ${restaurantId}
    GROUP BY l.mid, CASE WHEN l.mid IS NULL THEN l.copied END, l.choices, mi."id"`,
};

// ---- Result types (plain, serializable) ------------------------------------------------------

export type Totals = { sales: number; orders: number; items: number; averageOrder: number };
export type Kpis = { current: Totals; previous: Totals; inProgress: { orders: number; value: number } };
export type DayPoint = { day: LocalDate; orders: number; sales: number };
export type HourPoint = { hour: number; orders: number };
export type DishRow = { id: string | null; name: string; removed: boolean; quantity: number; sales: number; thumb: string | null };
export type OnTempo = { timed: number; onTempo: number; share: number | null };
export type RecentOrder = { id: string; status: string; createdAt: Date; table: number; items: number; total: number };
export type CategoryRow = { name: string | null; unknown: boolean; quantity: number; sales: number; share: number };
export type TableRow = { number: number; orders: number; sales: number };

// ---- Runners ------------------------------------------------------------------------------------

// Today's date in the restaurant time zone, according to the DATABASE's clock and tz rules.
export async function getLocalToday(): Promise<LocalDate> {
  const rows = await prisma.$queryRaw<{ today: string }[]>(statsSql.today());
  return rows[0].today;
}

export async function getTotals(restaurantId: string, p: Period): Promise<Totals> {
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
  const rows = await prisma.$queryRaw<{ id: string | null; name: string; removed: boolean; thumb: string | null; qty: bigint; sales: bigint }[]>(
    statsSql.topDishes(restaurantId, range.current),
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    removed: r.removed,
    thumb: r.thumb,
    quantity: toSafeNumber(r.qty, "quantity"),
    sales: toSafeNumber(r.sales, "sales"),
  }));
}

/** Served orders of the period placed-to-served within TEMPO_BUDGET_MIN (lib/tempo.ts). */
export async function getOnTempo(restaurantId: string, p: Period): Promise<OnTempo> {
  const [row] = await prisma.$queryRaw<{ timed: bigint; on_tempo: bigint }[]>(statsSql.onTempo(restaurantId, p, TEMPO_BUDGET_MIN));
  const timed = toSafeNumber(row?.timed, "timed orders");
  const onTempo = toSafeNumber(row?.on_tempo, "on-tempo orders");
  return { timed, onTempo, share: timed > 0 ? onTempo / timed : null };
}

export const RECENT_ORDERS_SHOWN = 6;
export async function getRecentOrders(restaurantId: string, p: Period): Promise<RecentOrder[]> {
  const rows = await prisma.$queryRaw<{ id: string; status: string; createdAt: Date; table: number; items: bigint; total: bigint }[]>(
    statsSql.recentOrders(restaurantId, p, RECENT_ORDERS_SHOWN),
  );
  return rows.map((r) => ({ id: r.id, status: r.status, createdAt: r.createdAt, table: toSafeNumber(r.table, "table"), items: toSafeNumber(r.items, "items"), total: toSafeNumber(r.total, "total") }));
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

// ---- Costs ------------------------------------------------------------------------------------

export type CostTotals = {
  sales: number;
  orders: number;
  completeOrders: number;
  completeSales: number;
  costOfGoods: number; // of cost-complete orders only
  margin: number; // completeSales - costOfGoods
  marginShare: number | null; // margin / completeSales; null when there are no cost-complete sales
  coverage: number | null; // completeSales / sales; null when there are no sales
  incompleteOrders: number; // costComplete FALSE
  untrackedOrders: number; // costComplete NULL (started before cost tracking, or never started)
};
export type WasteRow = { name: string; unit: string; quantity: number; value: number; unknown: number };
export type DishCostRow = {
  name: string;
  removed: boolean;
  quantity: number;
  sales: number;
  estimatedCost: number | null; // null = cost unknown
  estimatedMargin: number | null;
};
export type CostStats = {
  current: CostTotals;
  previous: CostTotals;
  waste: { movements: number; unknown: number; value: number };
  wasteTop: WasteRow[];
  dishes: DishCostRow[];
};

async function getCostTotals(restaurantId: string, p: Period): Promise<CostTotals> {
  const [r] = await prisma.$queryRaw<Record<string, bigint>[]>(statsSql.costs(restaurantId, p));
  const n = (k: string) => toSafeNumber(r?.[k], k);
  const sales = n("sales");
  const completeSales = n("complete_sales");
  const costOfGoods = n("cogs");
  const margin = completeSales - costOfGoods;
  return {
    sales,
    orders: n("orders"),
    completeOrders: n("complete_orders"),
    completeSales,
    costOfGoods,
    margin,
    marginShare: completeSales > 0 ? margin / completeSales : null,
    coverage: sales > 0 ? completeSales / sales : null,
    incompleteOrders: n("incomplete_orders"),
    untrackedOrders: n("untracked_orders"),
  };
}

// ESTIMATE per dish: current base recipe + current recipes of the chosen choices, at current
// average costs. Unknown (never skipped) when the dish or a chosen choice was deleted, the dish has
// no base recipe, or any needed ingredient has no average.
async function getDishCosts(restaurantId: string, p: Period): Promise<DishCostRow[]> {
  const groups = await prisma.$queryRaw<{ mid: string | null; copied: string; choices: string; qty: bigint; sales: bigint; live: boolean; current: string | null }[]>(
    statsSql.dishLines(restaurantId, p),
  );
  const mids = [...new Set(groups.filter((g) => g.live && g.mid).map((g) => g.mid as string))];
  const choiceIds = [...new Set(groups.flatMap((g) => (g.choices ? g.choices.split(",") : [])).filter((c) => c !== "-"))];
  const [base, extra] = await Promise.all([
    prisma.recipeLine.findMany({
      where: { menuItemId: { in: mids }, menuItem: { restaurantId }, ingredient: { restaurantId } },
      select: { menuItemId: true, quantity: true, ingredient: { select: { avgCostMicro: true } } },
    }),
    prisma.choiceRecipeLine.findMany({
      where: { optionChoiceId: { in: choiceIds }, optionChoice: { group: { menuItem: { restaurantId } } }, ingredient: { restaurantId } },
      select: { optionChoiceId: true, quantity: true, ingredient: { select: { avgCostMicro: true } } },
    }),
  ]);
  // Cost of one portion in micro-centime-thousandths (exact), or null if unknown.
  const sum = (lines: { quantity: bigint; ingredient: { avgCostMicro: bigint | null } }[]) =>
    lines.reduce<bigint | null>((acc, l) => (acc === null || l.ingredient.avgCostMicro === null ? null : acc + l.quantity * l.ingredient.avgCostMicro), BigInt(0));

  const rows = new Map<string, { name: string; removed: boolean; qty: number; sales: number; cost: bigint | null }>();
  for (const g of groups) {
    const key = g.live && g.mid ? `id:${g.mid}` : `name:${g.copied}`;
    const row = rows.get(key) ?? { name: g.live && g.current ? g.current : g.copied, removed: !g.live, qty: 0, sales: 0, cost: BigInt(0) };
    const qty = toSafeNumber(g.qty, "quantity");
    row.qty += qty;
    row.sales += toSafeNumber(g.sales, "sales");
    let portion: bigint | null = null;
    const chosen = g.choices ? g.choices.split(",") : [];
    if (g.live && g.mid && !chosen.includes("-")) {
      const baseLines = base.filter((b) => b.menuItemId === g.mid);
      if (baseLines.length > 0) {
        portion = sum(baseLines);
        for (const c of chosen) {
          const part = sum(extra.filter((e) => e.optionChoiceId === c));
          portion = portion === null || part === null ? null : portion + part;
        }
      }
    }
    row.cost = row.cost === null || portion === null ? null : row.cost + portion * BigInt(qty);
    rows.set(key, row);
  }
  return [...rows.values()]
    .map((r) => {
      const estimatedCost = r.cost === null ? null : toSafeNumber(divRoundHalfUp(r.cost, SCALE), "estimated cost");
      return { name: r.name, removed: r.removed, quantity: r.qty, sales: r.sales, estimatedCost, estimatedMargin: estimatedCost === null ? null : r.sales - estimatedCost };
    })
    .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name));
}

export async function getCostStats(restaurantId: string, range: ResolvedRange): Promise<CostStats> {
  const [current, previous, waste, wasteTop, dishes] = await Promise.all([
    getCostTotals(restaurantId, range.current),
    getCostTotals(restaurantId, range.previous),
    prisma.$queryRaw<{ movements: bigint; unknown: bigint; value: bigint }[]>(statsSql.waste(restaurantId, range.current)),
    prisma.$queryRaw<{ name: string; unit: string; qty: bigint; value: bigint; unknown: bigint }[]>(statsSql.wasteTop(restaurantId, range.current)),
    getDishCosts(restaurantId, range.current),
  ]);
  return {
    current,
    previous,
    waste: {
      movements: toSafeNumber(waste[0]?.movements, "waste movements"),
      unknown: toSafeNumber(waste[0]?.unknown, "waste unknown"),
      value: toSafeNumber(waste[0]?.value, "waste value"),
    },
    wasteTop: wasteTop.map((w) => ({
      name: w.name,
      unit: w.unit,
      quantity: toSafeNumber(w.qty, "waste quantity"),
      value: toSafeNumber(w.value, "waste value"),
      unknown: toSafeNumber(w.unknown, "waste unknown"),
    })),
    dishes,
  };
}

export type StatsDashboard = {
  kpis: Kpis;
  byDay: DayPoint[];
  byHour: HourPoint[];
  topDishes: DishRow[];
  byCategory: CategoryRow[];
  byTable: TableRow[];
  costs: CostStats;
  onTempo: { current: OnTempo; previous: OnTempo };
  recent: RecentOrder[];
};

export async function getStatsDashboard(restaurantId: string, range: ResolvedRange): Promise<StatsDashboard> {
  const [kpis, byDay, byHour, topDishes, byCategory, byTable, costs, onCurrent, onPrevious, recent] = await Promise.all([
    getKpis(restaurantId, range),
    getSalesByDay(restaurantId, range),
    getOrdersByHour(restaurantId, range),
    getTopDishes(restaurantId, range),
    getSalesByCategory(restaurantId, range),
    getSalesByTable(restaurantId, range),
    getCostStats(restaurantId, range),
    getOnTempo(restaurantId, range.current),
    getOnTempo(restaurantId, range.previous),
    getRecentOrders(restaurantId, range.current),
  ]);
  return { kpis, byDay, byHour, topDishes, byCategory, byTable, costs, onTempo: { current: onCurrent, previous: onPrevious }, recent };
}
