// Who may open the Stats page. Pure, so the test can check it without a request.
// Same rules as the other owner pages: anonymous -> sign in; not a member, or a member who
// is not OWNER -> 404 (notFound), so the page's existence is not revealed to staff.
export type StatsAccess = "sign-in" | "not-found" | "ok";

type StaffStatus =
  | { status: "anonymous" }
  | { status: "forbidden" }
  | { status: "ok"; role: string };

export function statsAccess(staff: StaffStatus): StatsAccess {
  if (staff.status === "anonymous") return "sign-in";
  if (staff.status === "forbidden" || staff.role !== "OWNER") return "not-found";
  return "ok";
}
