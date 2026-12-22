// POST { slug } -> { token, expiresIn }: a 10-minute token for THIS restaurant's kitchen channel
// (lib/realtime-token.ts), for a signed-in member of that restaurant only. Every answer is no-store.
// The restaurant id in the token comes from the membership, never from the request. No CORS header, and
// the session cookie is SameSite=Lax, so another site can neither send it nor read the answer.
import { getStaffContext } from "@/lib/staff";
import { mintKitchenToken, signingKey } from "@/lib/realtime-token";
import { takeToken } from "@/lib/throttle";

const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
// Per account: several screens may share one login (and the demo accounts are shared by every visitor).
// A screen asks about once every 7 minutes.
const LIMIT = { limit: 300, windowSeconds: 60 } as const;

export async function POST(request: Request) {
  try {
    const signing = signingKey();
    if (!signing) return refuse(404, "not_configured");
    const raw = await request.text();
    let slug: unknown = null;
    try {
      if (raw.length <= 500) slug = (JSON.parse(raw) as { slug?: unknown } | null)?.slug;
    } catch {}
    if (typeof slug !== "string" || !slug || slug.length > 100) return refuse(400, "bad_request");
    const staff = await getStaffContext(slug);
    if (staff.status === "anonymous") return refuse(401, "anonymous");
    if (staff.status !== "ok") return refuse(403, "forbidden");
    if (!(await takeToken(`realtime-token:user:${staff.user.id}`, LIMIT.limit, LIMIT.windowSeconds))) return refuse(429, "too_many_requests");
    return Response.json(mintKitchenToken(signing, staff.restaurant.id, Date.now()), { headers: NO_STORE });
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("realtime-token failed", { name: e?.name, code: e?.code });
    return refuse(500, "server_error");
  }
}
