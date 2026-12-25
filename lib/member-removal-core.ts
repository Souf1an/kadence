// Removing a team member, database layer (testable without a request). NOT "use server": only call it
// after the OWNER check (lib/team-members.ts removeMember). Errors are codes.
//
// One transaction does all of this (owner's decisions, Dec 21, 2026):
//   1. lock the Membership row (FOR UPDATE) of THIS restaurant: a second owner clicking at the same time
//      waits, then finds nothing (NOT_FOUND). A membership id of another restaurant matches nothing;
//   2. refuse yourself and any OWNER (owners cannot be removed for now; so the last owner never goes);
//   3. lock the user row, so two removals of the same person (two restaurants) are counted one after the
//      other, and lib/accept-invite.ts joinInvite (which locks it too) cannot add a membership in between;
//   4. delete ALL the person's sessions (every device, every restaurant), their password reset links, the
//      membership, and the pending invitations sent to their email for THIS restaurant (an old link must not
//      bring them back);
//   5. only if they have NO other restaurant left: delete their sign-in methods (password) and reset tokens,
//      swap the email for an unusable one. The NAME stays: stock movements keep saying who did them.
//      A person who still belongs to another restaurant keeps account, email and password (never locked
//      out of it: they just sign in again).
// Orders have no user column; stock movements (createdBy) and invitations (invitedBy) keep pointing at the
// user row, which is never deleted (no cascade, no foreign-key error). No migration.
import { prisma } from "@/lib/prisma";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { cancelResetLinks } from "@/lib/password-reset-links";

export type RemoveMemberError = "DEMO_RESTRICTED" | "NOT_FOUND" | "SELF" | "OWNER";
export type RemoveMemberResult =
  | { ok: true; name: string; accountWiped: boolean }
  | { ok: false; error: RemoveMemberError };

/** The unusable address a fully removed person gets (RFC 2606 .invalid never resolves). */
export const removedEmail = (userId: string) => `removed-${userId}@removed.invalid`;

export async function removeMember(
  restaurant: { id: string; isDemo: boolean },
  actorUserId: string,
  membershipId: unknown,
): Promise<RemoveMemberResult> {
  // Demo restaurants never lose members (their accounts are public); the demo reset rebuilds them anyway.
  if (restaurant.isDemo) return { ok: false, error: "DEMO_RESTRICTED" };
  const id = typeof membershipId === "string" ? membershipId : "";
  if (id.length < 1 || id.length > 64) return { ok: false, error: "NOT_FOUND" };

  return prisma.$transaction(async (tx): Promise<RemoveMemberResult> => {
    await boundIdleInTransaction(tx);
    const rows = await tx.$queryRaw<{ userId: string; role: string }[]>`
      SELECT "userId", "role"::text AS "role" FROM "Membership"
      WHERE "id" = ${id} AND "restaurantId" = ${restaurant.id}
      FOR UPDATE`;
    const target = rows[0];
    if (!target) return { ok: false, error: "NOT_FOUND" };
    if (target.userId === actorUserId) return { ok: false, error: "SELF" };
    if (target.role === "OWNER") return { ok: false, error: "OWNER" };

    const users = await tx.$queryRaw<{ name: string; email: string }[]>`
      SELECT "name", "email" FROM "user" WHERE "id" = ${target.userId} FOR UPDATE`;
    const user = users[0];
    if (!user) return { ok: false, error: "NOT_FOUND" };

    await tx.session.deleteMany({ where: { userId: target.userId } });
    await cancelResetLinks(tx, target.userId);
    await tx.membership.delete({ where: { id } });
    await tx.invitation.deleteMany({
      where: { restaurantId: restaurant.id, acceptedAt: null, email: { equals: user.email, mode: "insensitive" } },
    });

    const remaining = await tx.membership.count({ where: { userId: target.userId } });
    if (remaining > 0) return { ok: true, name: user.name, accountWiped: false };

    await tx.account.deleteMany({ where: { userId: target.userId } });
    // Better Auth keeps reset tokens as identifier "reset-password:<token>", value = the user id.
    await tx.verification.deleteMany({
      where: { OR: [{ value: target.userId }, { identifier: { contains: user.email, mode: "insensitive" } }] },
    });
    await tx.user.update({
      where: { id: target.userId },
      data: { email: removedEmail(target.userId), emailVerified: false, image: null, updatedAt: new Date() },
    });
    return { ok: true, name: user.name, accountWiped: true };
  }, STAFF_TX_OPTIONS);
}
