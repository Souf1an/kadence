"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findValidInvitation } from "@/lib/invite-token";
import { invitationRefusal } from "@/lib/demo-guard";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";
import { boundIdleInTransaction } from "@/lib/tx-idle";

export type AcceptError =
  | "NAME_REQUIRED"
  | "PASSWORD_LENGTH"
  | "PASSWORD_MISMATCH"
  | "INVITE_INVALID"
  | "ACCOUNT_EXISTS"
  | "CREATE_FAILED"
  | "DEMO_RESTRICTED";

export type AcceptResult =
  | { ok: true; email: string; slug: string }
  | { ok: false; error: AcceptError };

const INVALID = "INVITE_INVALID" as const;
const fail = (error: AcceptError): AcceptResult => ({ ok: false, error });

export async function acceptInvite(token: string, formData: FormData): Promise<AcceptResult> {
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  if (name.length < 2 || name.length > 80) return fail("NAME_REQUIRED");
  if (password.length < 8 || password.length > 128) {
    return fail("PASSWORD_LENGTH");
  }
  if (password !== confirm) return fail("PASSWORD_MISMATCH");

  const invitation = await findValidInvitation(token);
  if (!invitation) return fail(INVALID);
  // Demo accounts (public credentials) never join anything; demo restaurants never invite.
  if (invitationRefusal({ invitationEmail: invitation.email, restaurantIsDemo: invitation.restaurant.isDemo })) {
    return fail("DEMO_RESTRICTED");
  }

  const existing = await prisma.user.findUnique({
    where: { email: invitation.email },
    select: { id: true },
  });
  if (existing) {
    return fail("ACCOUNT_EXISTS");
  }

  // Claim the invitation atomically: only one request can win.
  const claimed = await prisma.invitation.updateMany({
    where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
    data: { acceptedAt: new Date() },
  });
  if (claimed.count !== 1) return fail(INVALID);

  try {
    const created = await auth.api.signUpEmail({
      body: { name, email: invitation.email, password },
    });

    await prisma.membership.upsert({
      where: {
        userId_restaurantId: {
          userId: created.user.id,
          restaurantId: invitation.restaurantId,
        },
      },
      update: { role: invitation.role },
      create: {
        userId: created.user.id,
        restaurantId: invitation.restaurantId,
        role: invitation.role,
      },
    });

    return { ok: true, email: invitation.email, slug: invitation.restaurant.slug };
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("acceptInvite failed", { name: e?.name, code: e?.code });
    await prisma.invitation.updateMany({
      where: { id: invitation.id },
      data: { acceptedAt: null },
    });
    return fail("CREATE_FAILED");
  }
}

export async function joinInvite(token: string): Promise<void> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const invitation = await findValidInvitation(token);
  if (!invitation || invitation.email !== session.user.email.toLowerCase()) {
    redirect(`/invite/${token}`);
  }
  // Demo accounts (public credentials) never join anything; demo restaurants never invite.
  if (invitationRefusal({ invitationEmail: invitation.email, restaurantIsDemo: invitation.restaurant.isDemo, userEmail: session.user.email })) {
    redirect(`/invite/${token}?error=DEMO_RESTRICTED`);
  }

  const claimed = await prisma.invitation.updateMany({
    where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
    data: { acceptedAt: new Date() },
  });
  if (claimed.count !== 1) redirect(`/invite/${token}`);

  let saved = true;
  try {
    // Lock the user row first (the same lock lib/member-removal-core.ts takes): a person being removed from
    // their LAST restaurant gets a new unusable email in that transaction. If it won, the email no longer
    // matches the invitation and nothing is added (the invitation is released below); if this won, the
    // removal then sees this membership and keeps the account. Never a membership on a wiped account.
    await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx);
      const rows = await tx.$queryRaw<{ email: string }[]>`SELECT "email" FROM "user" WHERE "id" = ${session.user.id} FOR UPDATE`;
      if (rows[0]?.email.toLowerCase() !== invitation.email) throw new Error("ACCOUNT_CHANGED");
      await tx.membership.upsert({
        where: { userId_restaurantId: { userId: session.user.id, restaurantId: invitation.restaurantId } },
        update: { role: invitation.role },
        create: { userId: session.user.id, restaurantId: invitation.restaurantId, role: invitation.role },
      });
    }, STAFF_TX_OPTIONS);
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("joinInvite failed", { name: e?.name, code: e?.code });
    saved = false;
    await prisma.invitation.updateMany({
      where: { id: invitation.id },
      data: { acceptedAt: null },
    });
  }

  redirect(saved ? `/kitchen/${invitation.restaurant.slug}` : `/invite/${token}`);
}