// How a password reset link is stored, and the one way to cancel a person's links. Small on purpose:
// lib/member-removal-core.ts needs only this, not Better Auth.
//
// One link = one row of Better Auth's "verification" table (no migration):
//   identifier  "pwreset:<SHA-256 of the token>"       the token itself is never stored
//   value       "<userId>|<restaurantId or 'operator'>"
// Better Auth's own reset tokens are "reset-password:<token>", so its endpoints can never accept ours.
import type { Prisma } from "@/app/generated/prisma/client";

export const RESET_IDENTIFIER = "pwreset:";

/** Cancels every reset link of one person. Call inside the transaction that changes who may use them. */
export async function cancelResetLinks(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.verification.deleteMany({
    where: { identifier: { startsWith: RESET_IDENTIFIER }, value: { startsWith: `${userId}|` } },
  });
}
