import { placeOrder } from "@/lib/place-order";

// POST an order from the customer's phone (lib/basket.ts). PUBLIC: placeOrder checks the table code and
// every price. Under /api/r/ on purpose, so the firewall's ordering rule (path contains /r/) still sees it.
// JSON only: another site's page cannot send this without a preflight, which is never answered.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => Response.json({ error: "bad_request" }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return refuse(415);
  let body: Parameters<typeof placeOrder>[0];
  try {
    const raw = await request.text();
    if (raw.length > 60_000) return refuse(413);
    body = JSON.parse(raw);
  } catch {
    return refuse(400);
  }
  if (typeof body?.requestKey !== "string") return refuse(400);
  return Response.json(await placeOrder(body), { headers: NO_STORE });
}
