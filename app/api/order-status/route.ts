import { orderStatusAllowed, parseOrderStatusInput, readOrderStatus } from "@/lib/order-status";

// POST { slug, tableCode, orderId } -> { status, statusChangedAt } (lib/order-status.ts). POST so that the
// order id and table code never appear in a URL or an access log. Every answer is no-store.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    let body: unknown = null;
    try {
      if (raw.length <= 1000) body = JSON.parse(raw);
    } catch {}
    const input = parseOrderStatusInput(body);
    if (!input) return refuse(400, "bad_request");
    if (!(await orderStatusAllowed(request.headers, input.orderId))) return refuse(429, "too_many_requests");
    const order = await readOrderStatus(input);
    return order ? Response.json(order, { headers: NO_STORE }) : refuse(404, "not_found");
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("order-status failed", { name: e?.name, code: e?.code });
    return refuse(500, "server_error");
  }
}
