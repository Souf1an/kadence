// One-time password reset links, database layer (testable without a request). NOT "use server": the
// server actions that will call it authenticate first. Errors are codes. Nothing here logs.
//
// Plan: kadence-handoff/ui-directions/password/PLAN.md. Rules:
// - 256 random bits; only the hash is stored (lib/password-reset-links.ts); valid 1 hour; works once;
// - an OWNER may make a link only for KITCHEN or WAITER staff whose ONLY restaurant is theirs, checked
//   when the link is made AND when it is used. Everyone else: the operator link (run by hand);
// - a new link cancels the person's older ones; a reset signs them out everywhere;
// - demo accounts are refused before any transaction opens;
// - every dead link (unknown, expired, used, cancelled, no longer allowed) answers INVALID_LINK.
//
// Both transactions lock the USER row first: the lock removeMember and joinInvite take too, so a removal
// or a join cannot slip between the eligibility check and the write.
import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { auth } from "@/lib/auth";
import { isDemoEmail } from "@/lib/demo-config";
import { hashToken } from "@/lib/invite-token";
import { cancelResetLinks, RESET_IDENTIFIER } from "@/lib/password-reset-links";
import { prisma } from "@/lib/prisma";
import { clientIpFrom, hashClientIp, takeToken } from "@/lib/throttle";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";

export const RESET_LINK_MS = 60 * 60 * 1000;
export const RESET_LIMITS = {
  make: { limit: 10, windowSeconds: 60 * 60 }, // per restaurant (operator: one shared bucket)
  redeem: { limit: 10, windowSeconds: 15 * 60 }, // per client (hashed IP; unknown clients share one)
} as const;
const OPERATOR = "operator";
/** Throttle key prefix. Only tests pass another one. */
const PREFIX = "pwreset";

export type CreateResetError = "DEMO_RESTRICTED" | "NOT_ALLOWED" | "NOT_FOUND" | "NOT_ELIGIBLE" | "RATE_LIMITED";
export type CreateResetResult = { ok: true; token: string; expiresAt: Date } | { ok: false; error: CreateResetError };
export type RedeemResetError = "INVALID_LINK" | "PASSWORD_LENGTH" | "RATE_LIMITED";
export type RedeemResetResult = { ok: true; email: string } | { ok: false; error: RedeemResetError };

const INVALID = { ok: false, error: "INVALID_LINK" } as const;

/** May this person's password be reset by a link made for `restaurantId` (null: made by the operator)? */
async function mayReset(db: Prisma.TransactionClient, userId: string, restaurantId: string | null): Promise<boolean> {
  // No password (a fully removed person): a link must never give them one back.
  if ((await db.account.count({ where: { userId, providerId: "credential" } })) !== 1) return false;
  if (restaurantId === null) return true;
  const memberships = await db.membership.findMany({ where: { userId }, select: { restaurantId: true, role: true } });
  const only = memberships.length === 1 ? memberships[0] : null;
  return only?.restaurantId === restaurantId && (only.role === "KITCHEN" || only.role === "WAITER");
}

/** Replaces the person's links with a new one. */
async function issueLink(userId: string, restaurantId: string | null): Promise<CreateResetResult> {
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!account) return { ok: false, error: "NOT_FOUND" };
  if (isDemoEmail(account.email)) return { ok: false, error: "DEMO_RESTRICTED" };

  const token = randomBytes(32).toString("base64url");
  return prisma.$transaction(async (tx): Promise<CreateResetResult> => {
    await boundIdleInTransaction(tx);
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${userId} FOR UPDATE`;
    if (!(await mayReset(tx, userId, restaurantId))) return { ok: false, error: "NOT_ELIGIBLE" };
    await cancelResetLinks(tx, userId);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RESET_LINK_MS);
    await tx.verification.create({
      data: {
        id: randomUUID(),
        identifier: RESET_IDENTIFIER + hashToken(token),
        value: `${userId}|${restaurantId ?? OPERATOR}`,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      },
    });
    return { ok: true, token, expiresAt };
  }, STAFF_TX_OPTIONS);
}

/** An OWNER of `restaurant` makes a link for one of its members. */
export async function createResetLink(
  restaurant: { id: string; isDemo: boolean },
  actorUserId: string,
  membershipId: unknown,
  prefix = PREFIX,
): Promise<CreateResetResult> {
  if (restaurant.isDemo) return { ok: false, error: "DEMO_RESTRICTED" };
  const actor = await prisma.membership.findFirst({
    where: { userId: actorUserId, restaurantId: restaurant.id, role: "OWNER" },
    select: { user: { select: { email: true } }, restaurant: { select: { isDemo: true } } },
  });
  if (!actor) return { ok: false, error: "NOT_ALLOWED" };
  if (actor.restaurant.isDemo || isDemoEmail(actor.user.email)) return { ok: false, error: "DEMO_RESTRICTED" };
  const id = typeof membershipId === "string" ? membershipId : "";
  if (id.length < 1 || id.length > 64) return { ok: false, error: "NOT_FOUND" };
  // Scoped to this restaurant: a membership id of another one matches nothing.
  const target = await prisma.membership.findFirst({ where: { id, restaurantId: restaurant.id }, select: { userId: true } });
  if (!target) return { ok: false, error: "NOT_FOUND" };
  const { limit, windowSeconds } = RESET_LIMITS.make;
  if (!(await takeToken(`${prefix}:make:${restaurant.id}`, limit, windowSeconds))) return { ok: false, error: "RATE_LIMITED" };
  return issueLink(target.userId, restaurant.id);
}

/** For owners and people in several restaurants. Run by hand by the operator; never reachable from the web. */
export async function createOperatorResetLink(rawEmail: unknown, prefix = PREFIX): Promise<CreateResetResult> {
  const email = String(rawEmail ?? "").trim().toLowerCase();
  if (isDemoEmail(email)) return { ok: false, error: "DEMO_RESTRICTED" };
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) return { ok: false, error: "NOT_FOUND" };
  const { limit, windowSeconds } = RESET_LIMITS.make;
  if (!(await takeToken(`${prefix}:make:${OPERATOR}`, limit, windowSeconds))) return { ok: false, error: "RATE_LIMITED" };
  return issueLink(user.id, null);
}

/** The stored link behind a token, if it has not expired. Read-only. */
async function findLink(token: unknown) {
  if (typeof token !== "string" || token.length !== 43) return null; // base64url of 32 bytes
  const row = await prisma.verification.findFirst({
    where: { identifier: RESET_IDENTIFIER + hashToken(token), expiresAt: { gt: new Date() } },
    select: { id: true, value: true },
  });
  if (!row) return null;
  const [userId, scope] = row.value.split("|");
  return { id: row.id, userId, restaurantId: scope === OPERATOR ? null : scope };
}

/** For the reset page: whose link is this? Only reads, so opening a link (or a chat preview) never uses it. */
export async function lookupResetLink(token: unknown): Promise<{ email: string } | null> {
  const link = await findLink(token);
  if (!link) return null;
  const user = await prisma.user.findUnique({ where: { id: link.userId }, select: { email: true } });
  if (!user || isDemoEmail(user.email) || !(await mayReset(prisma, link.userId, link.restaurantId))) return null;
  return { email: user.email };
}

/** Uses a link: sets the new password, signs the person out everywhere, and cancels their links. */
export async function redeemResetLink(
  token: unknown,
  password: unknown,
  requestHeaders: Headers,
  prefix = PREFIX,
): Promise<RedeemResetResult> {
  const ip = clientIpFrom(requestHeaders);
  const { limit, windowSeconds } = RESET_LIMITS.redeem;
  const client = ip ? `ip:${hashClientIp(ip)}` : "unknown";
  if (!(await takeToken(`${prefix}:redeem:${client}`, limit, windowSeconds))) return { ok: false, error: "RATE_LIMITED" };

  const context = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = context.password.config;
  if (typeof password !== "string" || password.length < minPasswordLength || password.length > maxPasswordLength) {
    return { ok: false, error: "PASSWORD_LENGTH" };
  }
  const link = await findLink(token);
  if (!link) return INVALID; // no hashing for an unknown token
  const user = await prisma.user.findUnique({ where: { id: link.userId }, select: { email: true } });
  if (!user || isDemoEmail(user.email)) return INVALID;

  const passwordHash = await context.password.hash(password); // slow: before any lock
  return prisma.$transaction(async (tx): Promise<RedeemResetResult> => {
    await boundIdleInTransaction(tx);
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${link.userId} FOR UPDATE`;
    // Single use: of two submits at once, the second finds the row already gone.
    const claimed = await tx.verification.deleteMany({ where: { id: link.id, expiresAt: { gt: new Date() } } });
    if (claimed.count !== 1) return INVALID;
    // Checked again: since the link was made the person may have joined a second restaurant, been promoted
    // or been removed. The link stays used up.
    if (!(await mayReset(tx, link.userId, link.restaurantId))) return INVALID;
    await tx.account.updateMany({
      where: { userId: link.userId, providerId: "credential" },
      data: { password: passwordHash, updatedAt: new Date() },
    });
    await tx.session.deleteMany({ where: { userId: link.userId } });
    await cancelResetLinks(tx, link.userId);
    return { ok: true, email: user.email };
  }, STAFF_TX_OPTIONS);
}
