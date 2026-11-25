// The OWNER rule, pure (no request needed), so tests can check it directly.
// getOwnerContext in lib/staff.ts applies it to the signed-in user's staff context.
type OkStaff = { status: "ok"; role: string };

export function ownerFrom<S extends { status: string }>(staff: S): (S & OkStaff) | null {
  return staff.status === "ok" && (staff as unknown as OkStaff).role === "OWNER" ? (staff as S & OkStaff) : null;
}
