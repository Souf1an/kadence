"use server";

// Invitation server actions: OWNER check, then lib/invitations-core.ts. Errors are codes.
// Logging: only the error's name and code (Prisma/pg messages can contain query details).
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { getAppUrl } from "@/lib/app-url";
import { createInvitation, type InviteCoreError } from "@/lib/invitations-core";

export type InviteError = "NOT_ALLOWED" | InviteCoreError | "SERVER_ERROR";

export type InviteState =
  | { ok: true; link: string; email: string }
  | { ok: false; error: InviteError }
  | null;

const logError = (label: string, error: unknown) => {
  const e = error as { name?: string; code?: string };
  console.error(label, { name: e?.name, code: e?.code });
};

export async function createInvite(
  slug: string,
  _prev: InviteState,
  formData: FormData,
): Promise<InviteState> {
  const staff = await getStaffContext(slug);
  if (staff.status !== "ok" || staff.role !== "OWNER") {
    return { ok: false, error: "NOT_ALLOWED" };
  }
  try {
    // Resolve the link base first: in production a missing BETTER_AUTH_URL throws
    // here, before anything is written, instead of producing a localhost link.
    const base = getAppUrl().url;
    const result = await createInvitation(staff.restaurant, staff.user.id, formData.get("email"), formData.get("role"));
    if (!result.ok) return result;
    revalidatePath(`/kitchen/${slug}/team`);
    return { ok: true, email: result.email, link: `${base}/invite/${result.token}` };
  } catch (error) {
    logError("createInvite failed", error);
    return { ok: false, error: "SERVER_ERROR" };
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
