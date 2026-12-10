// The owner sidebar cards (warm slice 2): Kitchen now, Today so far, Running low. Built only from data the
// app already has, read-only, scoped to one restaurant. Rendered by the staff shell (a layout), so the
// cards refresh with the board's realtime feed on Service (router.refresh re-renders layouts too) and
// otherwise on a full load or after an action; each card shows the time its numbers were read.
import { prisma } from "@/lib/prisma";
import { getLocalToday, getOnTempo, getTotals } from "@/lib/stats-core";
import { resolveRange } from "@/lib/stats-range";
import { stepStart, tempoOf, type TempoStep } from "@/lib/tempo";
import type { DisplayUnit } from "@/lib/inventory-units";

export const RUNNING_LOW_SHOWN = 3;
const ACTIVE: TempoStep[] = ["PENDING", "PREPARING", "READY"];

export type SidebarData = {
  readAt: Date;
  kitchen: Record<TempoStep, number> & { off: number };
  today: { sales: number; orders: number; onTempo: number | null };
  low: { count: number; items: { id: string; name: string; onHand: number; unit: DisplayUnit }[] };
};

export async function getSidebarData(restaurantId: string, now: Date): Promise<SidebarData> {
  const lowWhere = {
    restaurantId,
    archivedAt: null,
    lowStockThreshold: { gt: 0 },
    onHand: { lte: prisma.ingredient.fields.lowStockThreshold },
  };
  const [active, today, lowCount, lowItems] = await Promise.all([
    prisma.order.findMany({
      where: { restaurantId, status: { in: ACTIVE } },
      select: { status: true, createdAt: true, statusChangedAt: true },
    }),
    getLocalToday().then(async (day) => {
      const p = resolveRange("today", day).current;
      const [totals, on] = await Promise.all([getTotals(restaurantId, p), getOnTempo(restaurantId, p)]);
      return { ...totals, onTempo: on.share };
    }),
    prisma.ingredient.count({ where: lowWhere }),
    prisma.ingredient.findMany({
      where: lowWhere,
      orderBy: [{ onHand: "asc" }, { name: "asc" }],
      take: RUNNING_LOW_SHOWN,
      select: { id: true, name: true, onHand: true, displayUnit: true },
    }),
  ]);
  const kitchen = { PENDING: 0, PREPARING: 0, READY: 0, off: 0 };
  for (const o of active) {
    const step = o.status as TempoStep;
    kitchen[step]++;
    if (tempoOf(step, now.getTime() - stepStart(o).getTime()).state === "off") kitchen.off++;
  }
  return {
    readAt: now,
    kitchen,
    today: { sales: today.sales, orders: today.orders, onTempo: today.onTempo },
    low: {
      count: lowCount,
      items: lowItems.map((i) => ({ id: i.id, name: i.name, onHand: Number(i.onHand), unit: i.displayUnit })),
    },
  };
}
