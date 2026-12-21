"use server";

// Team member server action: OWNER of THIS restaurant (the write hook, lib/staff.ts, which also refuses
// demo restaurants), then lib/member-removal-core.ts. Errors are codes. Logging: error name and code only.
import { revalidatePath } from "next/cache";
import { getOwnerContextForWrite } from "@/lib/staff";
import type { WriteRefusal } from "@/lib/demo-write-gate";
import { removeMember as removeMemberCore, type RemoveMemberError } from "@/lib/member-removal-core";

export type RemoveMemberActionError = "NOT_ALLOWED" | RemoveMemberError | "SERVER_ERROR" | WriteRefusal;
export type RemoveMemberState = { ok: true; name: string } | { ok: false; error: RemoveMemberActionError } | null;

// Bound with (slug, membershipId) in components/remove-member.tsx; useActionState then adds the previous
// state and the form data, which this action does not need (the arguments it ignores are not declared).
export async function removeMember(
  slug: string,
  membershipId: string,
): Promise<RemoveMemberState> {
  // The write hook: OWNER of this restaurant, then in a demo DEMO_RESTRICTED (the core refuses again).
  const staff = await getOwnerContextForWrite(slug, { demoRestricted: true });
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  try {
    const result = await removeMemberCore(staff.restaurant, staff.user.id, membershipId);
    if (!result.ok) return result;
    revalidatePath(`/kitchen/${slug}/team`);
    return { ok: true, name: result.name };
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("removeMember failed", { name: e?.name, code: e?.code });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
