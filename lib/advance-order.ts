"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { NEXT, canAdvance } from "@/lib/order-rules";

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
    const staff = await getStaffContext(slug);
    if (staff.status !== "ok") return { ok: false };
    if (!canAdvance(staff.role, from)) return { ok: false };

    const result = await prisma.order.updateMany({
      where: { id: orderId, restaurantId: staff.restaurant.id, status: from as From },
      data: { status: NEXT[from as From] },
    });

    revalidatePath(`/kitchen/${slug}`);
    return { ok: result.count === 1 };
  } catch (error) {
    console.error("advanceOrder failed", error);
    return { ok: false };
  }
}