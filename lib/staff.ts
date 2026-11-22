import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function getStaffContext(slug: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { status: "anonymous" as const };

  const membership = await prisma.membership.findFirst({
    where: { userId: session.user.id, restaurant: { slug } },
    include: { restaurant: true },
  });
  if (!membership) return { status: "forbidden" as const };

  return {
    status: "ok" as const,
    user: session.user,
    restaurant: membership.restaurant,
    role: membership.role,
  };
}

export async function getOwnerContext(slug: string) {
  const staff = await getStaffContext(slug);
  return staff.status === "ok" && staff.role === "OWNER" ? staff : null;
}