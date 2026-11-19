"use server";

import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";

export type InviteState =
  | { ok: true; link: string; email: string }
  | { ok: false; error: string }
  | null;

const INVITE_ROLES = ["KITCHEN", "WAITER"] as const;
const INVITE_DAYS = 7;

export async function createInvite(
  slug: string,
  _prev: InviteState,
  formData: FormData,
): Promise<InviteState> {
  const staff = await getStaffContext(slug);
  if (staff.status !== "ok" || staff.role !== "OWNER") {
    return { ok: false, error: "Not allowed." };
  }

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = INVITE_ROLES.find((r) => r === formData.get("role"));
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (!role) return { ok: false, error: "Choose a role." };

  try {
    const alreadyMember = await prisma.membership.findFirst({
      where: { restaurantId: staff.restaurant.id, user: { email } },
    });
    if (alreadyMember) {
      return { ok: false, error: "That person is already on the team." };
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");

    // A new invite for the same email replaces any pending one.
    await prisma.$transaction([
      prisma.invitation.deleteMany({
        where: { restaurantId: staff.restaurant.id, email, acceptedAt: null },
      }),
      prisma.invitation.create({
        data: {
          email,
          role,
          tokenHash,
          expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
          restaurantId: staff.restaurant.id,
          invitedById: staff.user.id,
        },
      }),
    ]);

    revalidatePath(`/kitchen/${slug}/team`);
    const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
    return { ok: true, email, link: `${base}/invite/${token}` };
  } catch (error) {
    console.error("createInvite failed", error);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

export async function revokeInvite(slug: string, invitationId: string): Promise<void> {
  const staff = await getStaffContext(slug);
  if (staff.status !== "ok" || staff.role !== "OWNER") return;

  await prisma.invitation.deleteMany({
    where: { id: invitationId, restaurantId: staff.restaurant.id, acceptedAt: null },
  });
  revalidatePath(`/kitchen/${slug}/team`);
}