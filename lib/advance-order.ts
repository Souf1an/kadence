"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";

const NEXT = {
  PENDING: "PREPARING",
  PREPARING: "READY",
  READY: "SERVED",
} as const;

type From = keyof typeof NEXT;

export async function advanceOrder(
  slug: string,
  orderId: string,
  from: string,
): Promise<{ ok: boolean }> {
  if (
    typeof slug !== "string" ||
    typeof orderId !== "string" ||
    !Object.hasOwn(NEXT, from)
  ) {
    return { ok: false };
  }

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!restaurant) return { ok: false };

    const result = await prisma.order.updateMany({
      where: { id: orderId, restaurantId: restaurant.id, status: from as From },
      data: { status: NEXT[from as From] },
    });

    revalidatePath(`/kitchen/${slug}`);
    return { ok: result.count === 1 };
  } catch (error) {
    console.error("advanceOrder failed", error);
    return { ok: false };
  }
}