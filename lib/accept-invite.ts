"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findValidInvitation } from "@/lib/invite-token";

export type AcceptResult =
  | { ok: true; email: string; slug: string }
  | { ok: false; error: string };

const INVALID = "This invitation is no longer valid.";
const fail = (error: string): AcceptResult => ({ ok: false, error });

export async function acceptInvite(token: string, formData: FormData): Promise<AcceptResult> {
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  if (name.length < 2 || name.length > 80) return fail("Please enter your name.");
  if (password.length < 8 || password.length > 128) {
    return fail("Password must be 8 to 128 characters.");
  }
  if (password !== confirm) return fail("The passwords don't match.");

  const invitation = await findValidInvitation(token);
  if (!invitation) return fail(INVALID);

  const existing = await prisma.user.findUnique({
    where: { email: invitation.email },
    select: { id: true },
  });
  if (existing) {
    return fail("An account with this email already exists. Sign in, then open the link again.");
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
    console.error("acceptInvite failed", error);
    await prisma.invitation.updateMany({
      where: { id: invitation.id },
      data: { acceptedAt: null },
    });
    return fail("Could not create the account. Please try again.");
  }
}

export async function joinInvite(token: string): Promise<void> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const invitation = await findValidInvitation(token);
  if (!invitation || invitation.email !== session.user.email.toLowerCase()) {
    redirect(`/invite/${token}`);
  }

  const claimed = await prisma.invitation.updateMany({
    where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
    data: { acceptedAt: new Date() },
  });
  if (claimed.count !== 1) redirect(`/invite/${token}`);

  let saved = true;
  try {
    await prisma.membership.upsert({
      where: {
        userId_restaurantId: {
          userId: session.user.id,
          restaurantId: invitation.restaurantId,
        },
      },
      update: { role: invitation.role },
      create: {
        userId: session.user.id,
        restaurantId: invitation.restaurantId,
        role: invitation.role,
      },
    });
  } catch (error) {
    console.error("joinInvite failed", error);
    saved = false;
    await prisma.invitation.updateMany({
      where: { id: invitation.id },
      data: { acceptedAt: null },
    });
  }

  redirect(saved ? `/kitchen/${invitation.restaurant.slug}` : `/invite/${token}`);
}