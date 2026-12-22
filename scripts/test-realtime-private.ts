// The private kitchen channel against the REAL Supabase project of .env (DEV): who may listen, who may send,
// expiry and renewal. Needs the signing key imported into that project (HANDOFF) and migration
// private_kitchen_channel applied.
//   npx tsx --env-file=.env scripts/test-realtime-private.ts
// RT_PUBLIC_OFF=1: "Allow public access to channels" is OFF in the dashboard, so public joins must be refused.
// Throwaway data (scripts/realtime-fixture.ts), removed in `finally`.
import { generateKeyPairSync, sign } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createLiveChannel, createTokenSource, type ChannelStatus } from "../lib/live-channel";
import { prisma } from "../lib/prisma";
import { mintKitchenToken, parseSigningKey, RESTAURANT_CLAIM, SIGNING_KEY_VARIABLE, type SigningKey } from "../lib/realtime-token";
import { kitchenTopic } from "../lib/realtime-topic";
import { reportFailure, startStep } from "./test-report";
import { insertOrder, makeWorld } from "./realtime-fixture";

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const publicOff = process.env.RT_PUBLIC_OFF === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const clients: SupabaseClient[] = [];
// With a token: the client keeps THAT token for every retry and heartbeat. (Without the accessToken option the
// library hands the publishable key back at the next heartbeat, and a retry would then test the wrong thing.)
function client(token?: string) {
  const c = createClient(URL_, KEY, token ? { accessToken: async () => token } : { auth: { persistSession: false, autoRefreshToken: false } });
  clients.push(c);
  return c;
}

type Listener = { status: string; got: () => number; send: () => Promise<string>; state: () => string };
// Joins a topic (private with a token, private with the publishable key alone, or public) and counts pings.
async function join(topic: string, opts: { token?: string; isPrivate: boolean }): Promise<Listener> {
  const c = client(opts.token);
  if (opts.token) await c.realtime.setAuth();
  let got = 0;
  const channel = c.channel(topic, { config: { private: opts.isPrivate } }).on("broadcast", { event: "orders_changed" }, () => { got++; });
  const status = await new Promise<string>((resolve) => {
    const t = setTimeout(() => resolve("TIMED_OUT"), 12_000);
    channel.subscribe((s) => { clearTimeout(t); resolve(s); });
  });
  return { status, got: () => got, state: () => channel.state, send: async () => String(await channel.send({ type: "broadcast", event: "orders_changed", payload: {} })) };
}

// A token signed by hand, to get what the server would never issue (old, altered, wrong key).
function forge(signing: SigningKey, claims: Record<string, unknown>) {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const body = `${part({ alg: "ES256", kid: signing.kid, typ: "JWT" })}.${part(claims)}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key: signing.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const now = () => Math.floor(Date.now() / 1000);

async function restBroadcast(topic: string, token?: string) {
  const res = await fetch(`${URL_}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: KEY, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ messages: [{ topic, event: "orders_changed", payload: {}, private: true }] }),
    signal: AbortSignal.timeout(15_000),
  });
  return res.status;
}

async function main() {
  const signing = parseSigningKey(process.env[SIGNING_KEY_VARIABLE]);
  if (!signing) throw new Error(`${SIGNING_KEY_VARIABLE} is not set in .env`);
  const world = await makeWorld();
  try {
    const { a, b } = world;
    const topic = kitchenTopic(a.id);
    const order = () => insertOrder(a);
    const tokenA = mintKitchenToken(signing, a.id, Date.now()).token;
    const tokenB = mintKitchenToken(signing, b.id, Date.now()).token;

    startStep("a member listens");
    const member = await join(topic, { token: tokenA, isPrivate: true });
    check("member of A joins A's private channel", member.status === "SUBSCRIBED", member.status);
    await order();
    await sleep(5_000);
    check("an order in A reaches that member", member.got() === 1, `${member.got()}`);

    startStep("who may not listen");
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    const good = { role: "anon", [RESTAURANT_CLAIM]: a.id, iat: now(), exp: now() + 600 };
    const [h, , s] = tokenA.split(".");
    const altered = `${h}.${Buffer.from(JSON.stringify({ ...good, [RESTAURANT_CLAIM]: a.id, exp: now() + 9999 })).toString("base64url")}.${s}`;
    const refused: [string, string | undefined][] = [
      ["a stranger with the publishable key only", undefined],
      ["a member of restaurant B", tokenB],
      ["an expired token", forge(signing, { ...good, iat: now() - 1200, exp: now() - 600 })],
      ["an altered token (old signature)", altered],
      ["a token signed with another key", forge({ key: other, kid: signing.kid }, good)],
      ["our key, but no restaurant claim", forge(signing, { role: "anon", iat: now(), exp: now() + 600 })],
    ];
    const listeners: [string, Listener][] = [];
    for (const [name, token] of refused) listeners.push([name, await join(topic, { token, isPrivate: true })]);
    await order();
    await sleep(5_000);
    check("control: the member got this second order too", member.got() === 2, `${member.got()}`);
    for (const [name, l] of listeners) check(`refused: ${name} (join refused, nothing received)`, l.status !== "SUBSCRIBED" && l.got() === 0, `${l.status}, ${l.got()} received`);

    startStep("who may not send");
    const before = member.got();
    const second = await join(topic, { token: tokenA, isPrivate: true });
    await second.send(); // a member, on the private channel
    const stranger = await join(topic, { isPrivate: false });
    await stranger.send(); // a stranger, on the public channel of the same name
    const rest = [await restBroadcast(topic), await restBroadcast(topic, tokenA)]; // the HTTP send endpoint, asking for private
    await sleep(5_000);
    check("nothing a member or a stranger sends reaches the private channel", member.got() === before, `${member.got() - before} received; HTTP send answered ${rest.join("/")}`);
    check("...and the second member heard nothing either", second.got() === 0, `${second.got()}`);

    startStep("public channel");
    if (publicOff) {
      const open = await join(topic, { isPrivate: false });
      await order();
      await sleep(5_000);
      check("public access OFF: a public join is refused and hears nothing", open.status !== "SUBSCRIBED" && open.got() === 0, `${open.status}, ${open.got()}`);
    } else {
      console.log(`INFO  public access is assumed ON (RT_PUBLIC_OFF not set): a stranger on the public channel joined: ${stranger.status}`);
    }

    startStep("the token opens nothing else");
    for (const table of ["Order", "user", "Restaurant", "session"]) {
      const res = await fetch(`${URL_}/rest/v1/${table}?select=*&limit=1`, { headers: { apikey: KEY, authorization: `Bearer ${tokenA}` }, signal: AbortSignal.timeout(15_000) });
      const text = await res.text();
      check(`Data API, ${table}: no rows with the channel token`, !res.ok, `${res.status} ${text.slice(0, 80)}`);
      console.log(`INFO  Data API answered ${res.status} ${(/"code":"([^"]*)"/.exec(text)?.[1]) ?? ""}`);
    }

    startStep("expiry and renewal (about 3 minutes)");
    const short = (seconds: number) => forge(signing, { role: "anon", [RESTAURANT_CLAIM]: a.id, iat: now(), exp: now() + seconds });
    const stale = await join(topic, { token: short(70), isPrivate: true }); // never renewed
    let asked = 0;
    let joins = 0;
    const source = createTokenSource(async () => ({ kind: "ok", token: (asked++, short(70)), expiresInSeconds: 70 }), () => Date.now());
    const renewing = createClient(URL_, KEY, { accessToken: () => source.get() });
    clients.push(renewing);
    let got = 0;
    let opened = 0;
    const live = createLiveChannel({
      token: source,
      setAuth: () => renewing.realtime.setAuth(),
      open: (onStatus) => {
        opened++;
        const channel = renewing.channel(topic, { config: { private: true } }).on("broadcast", { event: "orders_changed" }, () => { got++; }).subscribe((x) => onStatus(x as ChannelStatus));
        return { state: () => channel.state, close: () => renewing.removeChannel(channel) };
      },
      onJoined: () => { joins++; },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    });
    await live.check();
    await sleep(160_000); // well past two lifetimes; the library renews at its heartbeats
    const [staleBefore, gotBefore] = [stale.got(), got];
    await order();
    await sleep(5_000);
    check("renewed: after more than two token lifetimes the order still arrives", got === gotBefore + 1, `${got - gotBefore} received, ${asked} tokens, ${opened} channels`);
    check("...on the first channel, never replaced", opened === 1 && joins === 1 && asked >= 3, `${opened} channels, ${joins} joins, ${asked} tokens`);
    check("not renewed: the server closed the channel at expiry, the order does not arrive", stale.got() === staleBefore && stale.state() !== "joined", `${stale.got() - staleBefore} received, ${stale.state()}`);

    startStep("reconnect after sleep");
    await renewing.realtime.disconnect(); // the socket dies, as when a phone sleeps
    await sleep(2_000);
    await live.wake();
    await sleep(6_000);
    const beforeWake = got;
    await order();
    await sleep(5_000);
    check("after a lost connection: rejoined, the board is told to reload, the next order arrives", joins >= 2 && got === beforeWake + 1, `${joins} joins, ${got - beforeWake} received`);
    await live.dispose();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    for (const c of clients) {
      await c.removeAllChannels();
      c.realtime.disconnect();
    }
    const left = await world.cleanup();
    check("cleanup: zero rows left", left === 0, String(left));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}
void main();
