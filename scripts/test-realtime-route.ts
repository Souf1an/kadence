// POST /api/realtime-token over HTTP, against a local production server (no Supabase Realtime is contacted):
// who gets a token and what is in it, and that the signing key reaches neither the browser nor the log.
//   npx tsx scripts/with-server.ts scripts/test-realtime-route.ts                                  key set
//   npx tsx scripts/with-server.ts --server-env SUPABASE_JWT_PRIVATE_KEY= scripts/test-realtime-route.ts
//                                                                        no key: the app as before
import { createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { removeMember } from "../lib/member-removal-core";
import { prisma } from "../lib/prisma";
import { RESTAURANT_CLAIM, SIGNING_KEY_VARIABLE } from "../lib/realtime-token";
import { reportFailure, startStep } from "./test-report";
import { getPage, signIn } from "./action-form";
import { makeWorld, type TestUser } from "./realtime-fixture";

const BASE = process.env.BASE_URL!;
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const noKey = (process.env.WITH_SERVER_ENV_NAMES ?? "").split(",").includes(SIGNING_KEY_VARIABLE);

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
let ipN = 60;
const login = (u: TestUser) => signIn(BASE, ORIGIN, u.email, u.password, `203.0.113.${ipN++}`);

async function ask(cookie: string, body: unknown) {
  const res = await fetch(`${BASE}/api/realtime-token`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  return { status: res.status, text, noStore: res.headers.get("cache-control") === "no-store", cors: res.headers.get("access-control-allow-origin") };
}
const claimsOf = (text: string) => JSON.parse(Buffer.from((JSON.parse(text) as { token: string }).token.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
// What the board page told the browser: the live component's mode.
const boardMode = (html: string) => /privateChannel\\?":(true|false)/.exec(html)?.[1] ?? "absent";

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

async function main() {
  if (!BASE) throw new Error("run through scripts/with-server.ts");
  const raw = process.env[SIGNING_KEY_VARIABLE];
  if (!raw) throw new Error(`${SIGNING_KEY_VARIABLE} is not in .env: the key-set mode cannot be judged`);
  const jwk = JSON.parse(raw) as { d: string; x: string; y: string; kid: string; kty: string; crv: string };
  const world = await makeWorld();
  try {
    const { a, b, users } = world;
    const owner = await login(users.owner);
    const board = await getPage(BASE, `/en/kitchen/${a.slug}`, owner);

    if (noKey) {
      startStep("no signing key");
      check("the board page runs the PUBLIC channel, as before", boardMode(board.html) === "false", boardMode(board.html));
      const r = await ask(owner, { slug: a.slug });
      check("no key: 404 not_configured, no-store, no token", r.status === 404 && r.text === '{"error":"not_configured"}' && r.noStore, `${r.status}`);
    } else {
      startStep("members get a token");
      check("the board page runs the PRIVATE channel", boardMode(board.html) === "true", boardMode(board.html));
      for (const who of ["owner", "kitchen", "waiter"] as const) {
        const cookie = who === "owner" ? owner : await login(users[who]);
        const r = await ask(cookie, { slug: a.slug });
        const claims = r.status === 200 ? claimsOf(r.text) : {};
        check(`${who} of A -> 200, no-store, no CORS header`, r.status === 200 && r.noStore && r.cors === null, `${r.status}`);
        check(`${who}: role anon, restaurant A, 10 minutes`, claims.role === "anon" && claims[RESTAURANT_CLAIM] === a.id && (claims.exp as number) - (claims.iat as number) === 600, String(claims.role));
        if (r.status === 200) {
          const [h, p, s] = (JSON.parse(r.text) as { token: string }).token.split(".");
          const pub = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: "jwk" });
          check(`${who}: signed with our key`, verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
        }
      }
      const injected = await ask(owner, { slug: a.slug, restaurantId: b.id, [RESTAURANT_CLAIM]: b.id, role: "service_role" });
      check("ids and a role sent in the request are ignored", injected.status === 200 && claimsOf(injected.text)[RESTAURANT_CLAIM] === a.id && claimsOf(injected.text).role === "anon");

      startStep("refusals");
      const anonymous = await ask("", { slug: a.slug });
      check("no session -> 401, no token", anonymous.status === 401 && !anonymous.text.includes("token\":"), `${anonymous.status}`);
      const ownerb = await login(users.ownerb);
      const cross = await ask(ownerb, { slug: a.slug });
      check("owner of B asking for A -> 403, no token", cross.status === 403 && cross.text === '{"error":"forbidden"}' && cross.noStore, `${cross.status}`);
      const unknown = await ask(owner, { slug: "rt-test-none" });
      check("unknown restaurant -> the same 403", unknown.status === 403 && unknown.text === cross.text, `${unknown.status}`);
      for (const [name, body] of [["not JSON", "nope"], ["no slug", {}], ["oversized", { slug: "x".repeat(600) }]] as const) {
        const r = await ask(owner, body);
        check(`${name} -> 400`, r.status === 400, `${r.status}`);
      }
      const get = await fetch(`${BASE}/api/realtime-token`, { headers: { cookie: owner } });
      check("GET -> 405", get.status === 405, `${get.status}`);

      startStep("removed member");
      const gone = await login(users.gone);
      check("before removal: a token", (await ask(gone, { slug: a.slug })).status === 200);
      const removed = await removeMember({ id: a.id, isDemo: false }, users.owner.id, users.gone.membershipId);
      const after = await ask(gone, { slug: a.slug });
      check("after removal, the same open screen: 401, no new token", removed.ok && after.status === 401, `${after.status}`);
      await prisma.membership.delete({ where: { id: users.waiter.membershipId } });
      const waiter = await login(users.waiter);
      check("signed in but no longer a member -> 403", (await ask(waiter, { slug: a.slug })).status === 403);
    }

    startStep("the key stays on the server");
    check("the board page does not hold the key", !board.html.includes(jwk.d) && !board.html.includes(jwk.kid));
    const statics = filesUnder(".next/static");
    check("no file sent to browsers (.next/static) holds the key", statics.length > 0 && statics.every((f) => { const t = readFileSync(f, "utf8"); return !t.includes(jwk.d) && !t.includes(jwk.kid); }), `${statics.length} files`);
    const log = process.env.SERVER_LOG ? readFileSync(process.env.SERVER_LOG, "utf8") : "";
    check("the server log holds no key and no token", !!process.env.SERVER_LOG && !log.includes(jwk.d) && !/eyJ[A-Za-z0-9_-]{20,}\.eyJ/.test(log));
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    const left = await world.cleanup();
    check("cleanup: zero rows left", left === 0, String(left));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures}/${checks} checks passed (${noKey ? "no signing key" : "signing key set"})`);
  process.exitCode = failures ? 1 : 0;
}
void main();
