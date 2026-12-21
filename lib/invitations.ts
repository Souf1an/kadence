"use server";

// Invitation server actions: OWNER check, then lib/invitations-core.ts. Errors are codes.
// Logging: only the error's name and code (Prisma/pg messages can contain query details).
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getOwnerContextForWrite } from "@/lib/staff";
import type { WriteRefusal } from "@/lib/demo-write-gate";
import { getAppUrl } from "@/lib/app-url";
import { createInvitation, type InviteCoreError } from "@/lib/invitations-core";

export type InviteError = "NOT_ALLOWED" | InviteCoreError | "SERVER_ERROR" | WriteRefusal;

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
  // The write hook (lib/staff.ts): OWNER, then in a demo DEMO_RESTRICTED (demo restaurants never invite;
  // the core refuses again from the restaurant row).
  const staff = await getOwnerContextForWrite(slug, { demoRestricted: true });
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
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

export type RevokeInviteState = { ok: true } | { ok: false; error: "NOT_ALLOWED" | "SERVER_ERROR" | WriteRefusal } | null;

// Bound with (slug, invitationId) in components/cancel-invite.tsx. A refusal or a failure comes back as a
// code (shown inside the pop-up) and deletes nothing. An invitation that is already gone is a success.
export async function revokeInvite(slug: string, invitationId: string): Promise<RevokeInviteState> {
  const staff = await getOwnerContextForWrite(slug); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  try {
    await prisma.invitation.deleteMany({
      where: { id: invitationId, restaurantId: staff.restaurant.id, acceptedAt: null },
    });
    revalidatePath(`/kitchen/${slug}/team`);
    return { ok: true };
  } catch (error) {
    logError("revokeInvite failed", error);
    return { ok: false, error: "SERVER_ERROR" };
  }
}
