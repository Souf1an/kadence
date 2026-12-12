import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function findValidInvitation(token: string) {
  if (token.length !== 43) return null; // base64url of 32 random bytes

  return prisma.invitation.findFirst({
    where: {
      tokenHash: hashToken(token),
      acceptedAt: null,
      expiresAt: { gt: new Date() },
    },
    include: { restaurant: { select: { name: true, slug: true, isDemo: true } } },
  });
}
// The invitation page's view of a token (auth slice 3, Dec 12). findValidInvitation above stays THE check for the
// accept and join actions (claim, guards); this only chooses what the page says:
// - "invalid": malformed, unknown, or deleted (a revoked or replaced invitation is deleted, so it is indistinguishable
//   from a mistyped link: nothing about any restaurant is shown);
// - "used": accepted (the row is kept); "expired": past expiresAt and never accepted (owner decision Dec 12: both
//   show the restaurant's name, which the link's holder was already given);
// - "valid": the same conditions as findValidInvitation.
export type InvitationLookup =
  | { status: "invalid" }
  | { status: "valid" | "expired" | "used"; invitation: NonNullable<Awaited<ReturnType<typeof findInvitationRow>>> };

function findInvitationRow(token: string) {
  return prisma.invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { restaurant: { select: { name: true, slug: true, isDemo: true } } },
  });
}

export async function lookupInvitation(token: string, now = new Date()): Promise<InvitationLookup> {
  if (token.length !== 43) return { status: "invalid" };
  const invitation = await findInvitationRow(token);
  if (!invitation) return { status: "invalid" };
  if (invitation.acceptedAt) return { status: "used", invitation };
  if (invitation.expiresAt <= now) return { status: "expired", invitation };
  return { status: "valid", invitation };
}

// Whole days left on a valid invitation, 1..7 (the page's ticket: "4 days left"). Rounded up: an invitation with
// 3 days and 2 hours left has 4 days of use. Invitations last INVITE_DAYS = 7 days.
export function inviteDaysLeft(expiresAt: Date, now = new Date()): number {
  return Math.min(7, Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000)));
}
