// What a stranger holding only the publishable key can do. Used by final-check.ts and
// scripts/check-realtime-outside.ts. A pass needs the server to SAY no: a timeout, another error, or a key
// the project does not accept is never a pass.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export type Verdict = "PASS" | "FAIL" | "NOT PROVEN";
export type Join = { status: string; delivered: number };

export const publicVerdict = (j: Join): Verdict => (j.status.startsWith("SUBSCRIBED") || j.delivered > 0 ? "FAIL" : j.status.startsWith("CHANNEL_ERROR") && j.status.includes("PrivateOnly") ? "PASS" : "NOT PROVEN");
export const privateVerdict = (j: Join): Verdict => (j.status.startsWith("SUBSCRIBED") ? "FAIL" : j.status.startsWith("CHANNEL_ERROR") && j.status.includes("Unauthorized") ? "PASS" : "NOT PROVEN");
/** Off: PostgREST has no schema to serve (PGRST002). A database outage looks the same, so the database must answer too. */
export const apiVerdict = (http: number, code: string, databaseUp: boolean): Verdict =>
  http === 503 && code === "PGRST002" ? (databaseUp ? "PASS" : "NOT PROVEN") : http === 200 || code === "42501" ? "FAIL" : "NOT PROVEN";

export async function keyAccepted(url: string, key: string): Promise<boolean> {
  return fetch(`${url}/auth/v1/settings`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) }).then((r) => r.status === 200, () => false);
}

export async function outside(url: string, key: string) {
  const topic = `kitchen:outside-${randomUUID()}:orders`;
  let delivered = 0;
  const clients: { removeAllChannels: () => Promise<unknown>; realtime: { disconnect: () => unknown } }[] = [];
  const join = async (isPrivate: boolean, listen: boolean) => {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    clients.push(client);
    const channel = client.channel(topic, { config: { private: isPrivate } });
    if (listen) channel.on("broadcast", { event: "orders_changed" }, () => { delivered++; });
    const status = await new Promise<string>((resolve) => {
      const t = setTimeout(() => resolve("TIMED_OUT"), 12_000);
      channel.subscribe((s, e) => { clearTimeout(t); resolve(e ? `${s} (${e.message.slice(0, 120)})` : s); });
    });
    return { channel, status };
  };
  const listener = await join(false, true);
  const sender = await join(false, false);
  if (sender.status === "SUBSCRIBED") await sender.channel.send({ type: "broadcast", event: "orders_changed", payload: {} });
  await new Promise((r) => setTimeout(r, 4_000));
  const secret = await join(true, false);
  const res = await fetch(`${url}/rest/v1/Order?select=id&limit=1`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) })
    .then(async (r) => ({ http: r.status, code: /"code":"([^"]*)"/.exec(await r.text())?.[1] ?? "-" }), () => ({ http: 0, code: "no answer" }));
  for (const client of clients) {
    await client.removeAllChannels();
    client.realtime.disconnect();
  }
  return { publicJoin: { status: listener.status, delivered }, privateJoin: { status: secret.status, delivered: 0 }, api: res };
}
