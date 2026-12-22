// What a stranger with only the publishable key can do, seen from outside. Reads NEXT_PUBLIC_SUPABASE_URL and
// NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (both public). Touches no data: a random channel name, and GETs.
//   dev:         npx tsx --env-file=.env scripts/check-realtime-outside.ts
//   production:  set the two variables in the terminal (PROD-RUNBOOK), then npx tsx scripts/check-realtime-outside.ts
// Exit code 0 only when public channels are refused AND the Data API returns no data. No answer is NOT a
// refusal. The Data API's "off" answer looks like a database outage: check that the app works as well.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!url || !key?.startsWith("sb_publishable_")) throw new Error("set NEXT_PUBLIC_SUPABASE_URL and a publishable key (sb_publishable_...)");
  console.log(`project ${new URL(url).hostname.slice(0, 4)}…`);
  const topic = `kitchen:outside-${randomUUID()}:orders`;
  let got = 0;
  const join = async (isPrivate: boolean, listen: boolean) => {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const channel = client.channel(topic, { config: { private: isPrivate } });
    if (listen) channel.on("broadcast", { event: "orders_changed" }, () => { got++; });
    const status = await new Promise<string>((resolve) => {
      const t = setTimeout(() => resolve("TIMED_OUT"), 12_000);
      channel.subscribe((s, e) => { clearTimeout(t); resolve(e ? `${s} (${e.message.slice(0, 80)})` : s); });
    });
    return { client, channel, status };
  };
  const listener = await join(false, true);
  const sender = await join(false, false);
  if (sender.status === "SUBSCRIBED") await sender.channel.send({ type: "broadcast", event: "orders_changed", payload: {} });
  await sleep(4_000);
  // Refused means the server SAID no.
  const word = (status: string) => (status.startsWith("CHANNEL_ERROR") ? "REFUSED" : status.startsWith("SUBSCRIBED") ? "OPEN" : "NO ANSWER (not proven)");
  const publicRefused = word(listener.status) === "REFUSED" && got === 0;
  console.log(`public channel:  ${word(listener.status)}  (join: ${listener.status}; messages delivered: ${got})`);

  const secret = await join(true, false);
  console.log(`private channel: ${word(secret.status)}${word(secret.status) === "OPEN" ? " to a stranger (WRONG)" : ""}`);

  const res = await fetch(`${url}/rest/v1/Order?select=id&limit=1`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) });
  const code = /"code":"([^"]*)"/.exec(await res.text())?.[1] ?? "-";
  // Off: PostgREST has no schema to serve (PGRST002, or PGRST106/205 on some projects). On: a permission
  // error (42501) from the database itself, because the key has no table rights.
  const apiOff = !res.ok && code !== "42501";
  console.log(`Data API:        ${apiOff ? "OFF" : "ANSWERING"}  (HTTP ${res.status}, code ${code})`);

  for (const c of [listener, sender, secret]) {
    await c.client.removeAllChannels();
    c.client.realtime.disconnect();
  }
  process.exit(publicRefused && word(secret.status) === "REFUSED" && apiOff ? 0 : 1);
}
main().catch((e: Error) => {
  console.error(`could not check: ${e.message.slice(0, 160)}`);
  process.exit(2);
});
