// Invitation creation, database layer (testable without a request). NOT "use server": only call it
// after the OWNER check (lib/invitations.ts createInvite). Errors are codes.
//
// Demo rules (step 17a): the demo credentials are public, so
// - no invitation can be created IN a demo restaurant (isDemo), and
// - no invitation can be sent TO a demo address (@demo.invalid) in ANY restaurant,
// both with DEMO_RESTRICTED. Accepting/joining is refused for demo accounts in lib/accept-invite.ts.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";
import { isDemoEmail } from "@/lib/demo-config";

export type InviteCoreError = "INVALID_EMAIL" | "CHOOSE_ROLE" | "ALREADY_MEMBER" | "DEMO_RESTRICTED";
export type InviteCoreResult = { ok: true; email: string; token: string } | { ok: false; error: InviteCoreError };

const INVITE_ROLES = ["KITCHEN", "WAITER"] as const;
const INVITE_DAYS = 7;

export async function createInvitation(
  restaurant: { id: string; isDemo: boolean },
  invitedById: string,
  rawEmail: unknown,
  rawRole: unknown,
): Promise<InviteCoreResult> {
  if (restaurant.isDemo) return { ok: false, error: "DEMO_RESTRICTED" };
  const email = String(rawEmail ?? "").trim().toLowerCase();
  const role = INVITE_ROLES.find((r) => r === rawRole);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "INVALID_EMAIL" };
  if (isDemoEmail(email)) return { ok: false, error: "DEMO_RESTRICTED" };
  if (!role) return { ok: false, error: "CHOOSE_ROLE" };

  const alreadyMember = await prisma.membership.findFirst({ where: { restaurantId: restaurant.id, user: { email } } });
  if (alreadyMember) return { ok: false, error: "ALREADY_MEMBER" };

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  // A new invite for the same email replaces any pending one.
  await prisma.$transaction([
    prisma.invitation.deleteMany({ where: { restaurantId: restaurant.id, email, acceptedAt: null } }),
    prisma.invitation.create({
      data: {
        email,
        role,
        tokenHash,
        expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
        restaurantId: restaurant.id,
        invitedById,
      },
    }),
  ], STAFF_TX_OPTIONS);
  return { ok: true, email, token };
}
