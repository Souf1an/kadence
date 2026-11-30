import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ownerFrom } from "@/lib/owner";
import { demoWriteRefusal, type WriteOpts, type WriteRefusal } from "@/lib/demo-write-gate";

export async function getStaffContext(slug: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { status: "anonymous" as const };

  const membership = await prisma.membership.findFirst({
    where: { userId: session.user.id, restaurant: { slug } },
    include: { restaurant: true },
  });
  if (!membership) return { status: "forbidden" as const };

  return {
    status: "ok" as const,
    user: session.user,
    restaurant: membership.restaurant,
    role: membership.role,
  };
}

export async function getOwnerContext(slug: string) {
  return ownerFrom(await getStaffContext(slug));
}

// ---- The WRITE hook: every mutating staff or owner action starts here --------------------------
// Order: authorization (session, membership, and for the owner variant the OWNER role), then, in DEMO
// restaurants only, DEMO_RESTRICTED, the demo write throttle and the reset check (lib/demo-write-gate.ts),
// then the action. A refusal is { status: "refused", error }: the action returns that code and does
// nothing. Pages and other reads keep using getStaffContext / getOwnerContext (never throttled).
// scripts/test-demo-throttle.ts checks in the source that every exported mutating action reaches one of
// these two and never the plain variants directly.
export type WriteRefused = { status: "refused"; error: WriteRefusal };

export async function getStaffContextForWrite(slug: string, opts: WriteOpts = {}) {
  const staff = await getStaffContext(slug);
  if (staff.status !== "ok") return staff;
  const refusal = await demoWriteRefusal(staff.restaurant, await headers(), opts);
  return refusal ? ({ status: "refused", error: refusal } as WriteRefused) : staff;
}

export async function getOwnerContextForWrite(slug: string, opts: WriteOpts = {}) {
  const owner = ownerFrom(await getStaffContext(slug));
  if (!owner) return null;
  const refusal = await demoWriteRefusal(owner.restaurant, await headers(), opts);
  return refusal ? ({ status: "refused", error: refusal } as WriteRefused) : owner;
}

/** True for a refusal returned by the write hook. */
export function isRefused(x: unknown): x is WriteRefused {
  return !!x && typeof x === "object" && (x as { status?: string }).status === "refused";
}
