// POST { slug }: can the kitchen board be refreshed right now? The board asks BEFORE each refresh, because
// a refresh that fails can replace the board (components/board-sync.tsx).
// 200 yes; 401 / 403: signed out or not on this team (the page itself then redirects); 503: not now.
import { getStaffContext } from "@/lib/staff";

const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    let slug: unknown = null;
    try {
      if (raw.length <= 500) slug = (JSON.parse(raw) as { slug?: unknown } | null)?.slug;
    } catch {}
    if (typeof slug !== "string" || !slug || slug.length > 100) return answer(400);
    const staff = await getStaffContext(slug);
    if (staff.status === "anonymous") return answer(401);
    return answer(staff.status === "ok" ? 200 : 403);
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("board-status failed", { name: e?.name, code: e?.code });
    return answer(503);
  }
}
