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