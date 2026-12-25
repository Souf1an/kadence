// Password reset links (PLAN.md commit b): lib/password-reset-core.ts, called directly.
//   npx tsx --env-file=.env scripts/test-password-core.ts
// Throwaway data: restaurants pw-test-{a,b,d}-<hex>, users pw-<who>-<hex>@example.invalid and one
// pw-<hex>@demo.invalid; cleanup in `finally` with proof of zero leftover rows. The throttle keys start with
// pwtest-<hex>, so the real buckets are never touched.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import {
  createOperatorResetLink, createResetLink, lookupResetLink, redeemResetLink, RESET_LIMITS, RESET_LINK_MS,
} from "../lib/password-reset-core";
import { removeMember } from "../lib/member-removal-core";
import { purgeTestData } from "./test-cleanup";
import { reportFailure, startStep } from "./test-report";

const suffix = randomBytes(4).toString("hex");
const PREFIX = `pwtest-${suffix}`;
const restaurantIds: string[] = [];
const userIds: string[] = [];
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const code = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : (r.error ?? "?"));
let ipN = 1;
const newClient = () => new Headers({ "x-forwarded-for": `198.51.100.${ipN++}` }); // documentation range (RFC 5737)
const newPassword = () => randomBytes(18).toString("base64url");

type U = { id: string; email: string; password: string };
async function makeUser(who: string, email = `pw-${who}-${suffix}@example.invalid`): Promise<U> {
  const password = newPassword();
  const r = await auth.api.signUpEmail({ body: { name: `Pw ${who}`, email, password } });
  userIds.push(r.user.id);
  await prisma.session.deleteMany({ where: { userId: r.user.id } });
  return { id: r.user.id, email, password };
}
async function makeRestaurant(label: "a" | "b" | "d", isDemo = false) {
  const r = await prisma.restaurant.create({ data: { name: `Pw ${label} ${suffix}`, slug: `pw-test-${label}-${suffix}`, isDemo } });
  restaurantIds.push(r.id);
  return { id: r.id, isDemo };
}
type Role = "OWNER" | "KITCHEN" | "WAITER";
const join = async (u: U, restaurantId: string, role: Role) =>
  (await prisma.membership.create({ data: { userId: u.id, restaurantId, role }, select: { id: true } })).id;
const signInWorks = async (email: string, password: string) => {
  try { await auth.api.signInEmail({ body: { email, password } }); return true; } catch { return false; }
};
const sessions = (u: U) => prisma.session.count({ where: { userId: u.id } });
const links = (u: U) => prisma.verification.findMany({ where: { identifier: { startsWith: "pwreset:" }, value: { startsWith: `${u.id}|` } } });
const passwordHash = async (u: U) => (await prisma.account.findFirst({ where: { userId: u.id, providerId: "credential" } }))?.password ?? null;

async function main() {
  const a = await makeRestaurant("a"), b = await makeRestaurant("b"), d = await makeRestaurant("d", true);
  const owner = await makeUser("owner"), owner2 = await makeUser("owner2"), ownerb = await makeUser("ownerb");
  await join(owner, a.id, "OWNER"); await join(owner2, a.id, "OWNER"); await join(ownerb, b.id, "OWNER");
  const downer = await makeUser("downer"); await join(downer, d.id, "OWNER");
  const demo = await makeUser("demo", `pw-${suffix}@demo.invalid`);
  const demoInD = await join(demo, d.id, "KITCHEN");
  let n = 0;
  async function staff(role: Role = "KITCHEN") {
    const u = await makeUser(`k${++n}`);
    return { u, m: await join(u, a.id, role) };
  }
  // Each call gets its own bucket, so the 10-per-hour limit (tested on its own below) does not interfere.
  let buckets = 0;
  const make = (membershipId: string) => createResetLink(a, owner.id, membershipId, `${PREFIX}-m${buckets++}`);
  const mustMake = async (membershipId: string) => {
    const r = await make(membershipId);
    if (!r.ok) throw new Error(`could not make a link: ${r.error}`);
    return r;
  };
  const redeem = (token: unknown, password: unknown) => redeemResetLink(token, password, newClient(), PREFIX);
  /** A link that must be dead: same error at the page and at the submit, and the password unchanged. */
  async function isDead(label: string, token: unknown, u?: U) {
    const before = u ? await passwordHash(u) : null;
    const seen = await lookupResetLink(token);
    const r = await redeem(token, newPassword());
    check(`${label} -> INVALID_LINK, page shows nothing, password unchanged`,
      code(r) === "INVALID_LINK" && seen === null && (!u || (await passwordHash(u)) === before), `${code(r)} ${seen ? "page shows it" : ""}`);
  }

  startStep("create and store");
  console.log("== the link: what is stored, what is logged");
  const k = await staff();
  const logged: string[] = [];
  const real = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const capture = (...x: unknown[]) => void logged.push(x.map(String).join(" "));
  Object.assign(console, { log: capture, error: capture, warn: capture, info: capture, debug: capture });
  let first: Awaited<ReturnType<typeof make>>;
  let opened: ({ email: string } | null)[];
  const password = newPassword();
  let used: Awaited<ReturnType<typeof redeem>>;
  try {
    await auth.api.signInEmail({ body: { email: k.u.email, password: k.u.password } });
    await auth.api.signInEmail({ body: { email: k.u.email, password: k.u.password } });
    first = await make(k.m);
    const token = first.ok ? first.token : "";
    const row = (await links(k.u))[0];
    real.log(`      (token: ${token.length} characters)`);
    Object.assign(k, { row });
    opened = [await lookupResetLink(token), await lookupResetLink(token)];
    used = await redeem(token, password);
  } finally {
    Object.assign(console, real);
  }
  const token = first.ok ? first.token : "";
  const row = (k as { row?: Awaited<ReturnType<typeof links>>[number] }).row!;
  check("an owner makes a link for their kitchen member", first.ok, code(first));
  check("the token is 43 base64url characters (256 random bits)", /^[A-Za-z0-9_-]{43}$/.test(token));
  check("only its SHA-256 is stored", row?.identifier === `pwreset:${createHash("sha256").update(token).digest("hex")}` && !JSON.stringify(row).includes(token));
  check("the stored value is the person and the restaurant, nothing else", row?.value === `${k.u.id}|${a.id}`);
  const life = first.ok ? first.expiresAt.getTime() - row.createdAt!.getTime() : 0;
  check("it lasts exactly 1 hour", RESET_LINK_MS === 3_600_000 && life === RESET_LINK_MS && row.expiresAt.getTime() === (first.ok ? first.expiresAt.getTime() : 0), String(life));
  check("nothing was logged while making and using it, so neither token nor password", logged.every((l) => !l.includes(token) && !l.includes(password)), `${logged.length} lines`);
  check("opening the page twice only reads: the email both times, and the link still works", opened.every((o) => o?.email === k.u.email) && used.ok, code(used));
  check("after the reset: the new password works, the old one does not", (await signInWorks(k.u.email, password)) && !(await signInWorks(k.u.email, k.u.password)));
  await prisma.session.deleteMany({ where: { userId: k.u.id } });
  await isDead("the same link a second time", token, k.u);

  startStep("sessions");
  console.log("\n== a reset signs the person out everywhere");
  const s = await staff();
  await auth.api.signInEmail({ body: { email: s.u.email, password: s.u.password } });
  await auth.api.signInEmail({ body: { email: s.u.email, password: s.u.password } });
  await auth.api.signInEmail({ body: { email: owner.email, password: owner.password } });
  const ownerSessions = await sessions(owner);
  const had = await sessions(s.u);
  const sl = await mustMake(s.m);
  check("making a link signs nobody out", (await sessions(s.u)) === had && had === 2, String(had));
  check("using it removes every session of that person", (await redeem(sl.token, newPassword())).ok && (await sessions(s.u)) === 0);
  check("...and nobody else's", (await sessions(owner)) === ownerSessions && ownerSessions >= 1);

  startStep("single use");
  console.log("\n== two submits at the same time");
  for (let round = 1; round <= 3; round++) {
    const t = await staff();
    const l = await mustMake(t.m);
    const [p1, p2] = [newPassword(), newPassword()];
    const [r1, r2] = await Promise.all([redeem(l.token, p1), redeem(l.token, p2)]);
    const codes = [code(r1), code(r2)].sort().join(",");
    check(`round ${round}: exactly one succeeds, the other INVALID_LINK`, codes === "INVALID_LINK,ok", codes);
    const winner = r1.ok ? p1 : p2, loser = r1.ok ? p2 : p1;
    check(`round ${round}: the winner's password is the one set`, (await signInWorks(t.u.email, winner)) && !(await signInWorks(t.u.email, loser)));
    await prisma.session.deleteMany({ where: { userId: t.u.id } });
  }

  startStep("dead links");
  console.log("\n== expired, replaced, unknown, malformed: one answer");
  const e = await staff();
  const el = await mustMake(e.m);
  await prisma.verification.updateMany({ where: { value: { startsWith: `${e.u.id}|` } }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await isDead("an expired link", el.token, e.u);
  const old = await mustMake(e.m);
  const older = await mustMake(e.m);
  const newest = await mustMake(e.m);
  await isDead("an older link after a newer one was made", old.token, e.u);
  await isDead("...and the one in between", older.token, e.u);
  check("only one link is stored for the person", (await links(e.u)).length === 1);
  const [c1, c2] = await Promise.all([make(e.m), make(e.m)]);
  check("two links made at the same time -> only one of them is left", c1.ok && c2.ok && (await links(e.u)).length === 1, `${code(c1)},${code(c2)}`);
  await isDead("...so the earlier 'newest' link is dead", newest.token, e.u);
  await isDead("a token that was never made", randomBytes(32).toString("base64url"));
  for (const bad of ["", "x", "a".repeat(100), null, undefined, 123, {}]) await isDead(`token ${JSON.stringify(bad)?.slice(0, 12)}`, bad);
  const short = await mustMake(e.m);
  check("a password of 7 or 129 characters -> PASSWORD_LENGTH, the link is not used up",
    code(await redeem(short.token, "1234567")) === "PASSWORD_LENGTH" && code(await redeem(short.token, "x".repeat(129))) === "PASSWORD_LENGTH" && (await lookupResetLink(short.token)) !== null);

  startStep("who may make a link");
  console.log("\n== who may make a link");
  const w = await staff("WAITER");
  check("for a waiter -> ok", (await make(w.m)).ok);
  const ownerM = (await prisma.membership.findFirstOrThrow({ where: { userId: owner2.id } })).id;
  const selfM = (await prisma.membership.findFirstOrThrow({ where: { userId: owner.id } })).id;
  check("for another owner -> NOT_ELIGIBLE", code(await make(ownerM)) === "NOT_ELIGIBLE");
  check("for themselves -> NOT_ELIGIBLE", code(await make(selfM)) === "NOT_ELIGIBLE");
  const two = await staff();
  await join(two.u, b.id, "WAITER");
  check("for someone who also works in another restaurant -> NOT_ELIGIBLE, nothing stored", code(await make(two.m)) === "NOT_ELIGIBLE" && (await links(two.u)).length === 0);
  const v = await staff();
  check("B's owner, naming restaurant A -> NOT_ALLOWED", code(await createResetLink(a, ownerb.id, v.m, PREFIX)) === "NOT_ALLOWED");
  check("B's owner, naming restaurant B and A's member -> NOT_FOUND", code(await createResetLink(b, ownerb.id, v.m, PREFIX)) === "NOT_FOUND");
  check("A's kitchen staff, for a colleague -> NOT_ALLOWED", code(await createResetLink(a, w.u.id, v.m, PREFIX)) === "NOT_ALLOWED");
  for (const bad of ["", "nope", "x".repeat(100), null, 5]) check(`membership id ${JSON.stringify(bad).slice(0, 12)} -> NOT_FOUND`, code(await make(bad as string)) === "NOT_FOUND");
  check("no refusal stored a link", (await links(v.u)).length === 0 && (await links(owner2)).length === 0 && (await links(owner)).length === 0);

  startStep("checked again at use");
  console.log("\n== things that change after the link was made");
  const j = await staff();
  const jl = await mustMake(j.m);
  await join(j.u, b.id, "KITCHEN");
  await isDead("they joined a SECOND restaurant", jl.token, j.u);
  await prisma.membership.deleteMany({ where: { userId: j.u.id, restaurantId: b.id } });
  await isDead("...and the link stays used up after they leave it again", jl.token, j.u);
  const p = await staff();
  const pl = await mustMake(p.m);
  await prisma.membership.update({ where: { id: p.m }, data: { role: "OWNER" } });
  await isDead("they were made an owner", pl.token, p.u);
  const g = await staff();
  const gl = await mustMake(g.m);
  await prisma.membership.delete({ where: { id: g.m } });
  await isDead("their membership was deleted by hand (not through the app)", gl.token, g.u);

  startStep("removal");
  console.log("\n== removing the member cancels their links");
  const r = await staff();
  const rl = await mustMake(r.m);
  check("remove them (their only restaurant)", (await removeMember(a, owner.id, r.m)).ok);
  check("...their link row is gone", (await links(r.u)).length === 0);
  await isDead("...and the link is dead", rl.token);
  check("...and they got no password back", (await passwordHash(r.u)) === null);
  // Removed from A while also in B: the account is kept, the link must still be cancelled.
  const x = await staff();
  const xl = await mustMake(x.m);
  await join(x.u, b.id, "WAITER");
  check("remove from A someone who joined B after the link was made", (await removeMember(a, owner.id, x.m)).ok);
  check("...their link row is gone, account kept", (await links(x.u)).length === 0 && (await passwordHash(x.u)) !== null);
  await isDead("...and the link is dead", xl.token, x.u);

  startStep("operator link");
  console.log("\n== the operator link (owners, several restaurants)");
  const op = await createOperatorResetLink(` ${owner2.email.toUpperCase()} `, PREFIX);
  check("for an owner -> ok, and it can be used", op.ok && (await redeem(op.ok ? op.token : "", newPassword())).ok, code(op));
  const op2 = await createOperatorResetLink(two.u.email, PREFIX);
  check("for someone in two restaurants -> ok, and it can be used", op2.ok && (await redeem(op2.ok ? op2.token : "", newPassword())).ok, code(op2));
  check("for an unknown email -> NOT_FOUND", code(await createOperatorResetLink(`pw-nobody-${suffix}@example.invalid`, PREFIX)) === "NOT_FOUND");
  check("for a removed person's old email -> NOT_FOUND", code(await createOperatorResetLink(r.u.email, PREFIX)) === "NOT_FOUND");
  const bare = await staff();
  await prisma.account.deleteMany({ where: { userId: bare.u.id } });
  check("for an account with no password -> NOT_ELIGIBLE (a link never creates one)", code(await createOperatorResetLink(bare.u.email, PREFIX)) === "NOT_ELIGIBLE" && (await links(bare.u)).length === 0);

  startStep("demo");
  console.log("\n== demo accounts: refused before any transaction");
  const tx = prisma.$transaction;
  let opened2 = 0;
  (prisma as unknown as { $transaction: unknown }).$transaction = () => { opened2++; return Promise.reject(new Error("no transaction expected")); };
  const planted = randomBytes(32).toString("base64url");
  try {
    check("in a demo restaurant -> DEMO_RESTRICTED", code(await createResetLink(d, downer.id, demoInD, PREFIX)) === "DEMO_RESTRICTED");
    check("...even if the caller says isDemo=false", code(await createResetLink({ id: d.id, isDemo: false }, downer.id, demoInD, PREFIX)) === "DEMO_RESTRICTED");
    const dm = await join(demo, a.id, "KITCHEN");
    check("a demo account that is somehow a member of a normal restaurant -> DEMO_RESTRICTED", code(await make(dm)) === "DEMO_RESTRICTED");
    await prisma.membership.delete({ where: { id: dm } });
    check("operator link for a demo email -> DEMO_RESTRICTED", code(await createOperatorResetLink(demo.email, PREFIX)) === "DEMO_RESTRICTED");
    // A link that should never exist, planted by hand.
    await prisma.verification.create({ data: {
      id: `pw-planted-${suffix}`, identifier: `pwreset:${createHash("sha256").update(planted).digest("hex")}`,
      value: `${demo.id}|operator`, expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), updatedAt: new Date(),
    } });
    await isDead("a planted link for a demo account", planted, demo);
    check("no transaction was opened for any of these", opened2 === 0, String(opened2));
  } finally {
    (prisma as unknown as { $transaction: unknown }).$transaction = tx;
  }

  startStep("limits");
  console.log("\n== rate limits");
  const lm = await staff();
  const own = `${PREFIX}-make`;
  const made: string[] = [];
  for (let i = 0; i <= RESET_LIMITS.make.limit; i++) made.push(code(await createResetLink(a, owner.id, lm.m, own)));
  check("10 links per hour per restaurant, the 11th RATE_LIMITED", made.slice(0, 10).every((c) => c === "ok") && made[10] === "RATE_LIMITED" && RESET_LIMITS.make.limit === 10, made.join(","));
  check("...another restaurant is not affected", code(await createResetLink(b, ownerb.id, "nope", own)) === "NOT_FOUND" && code(await createOperatorResetLink(owner2.email, own)) === "ok");
  const same = newClient();
  const tries: string[] = [];
  for (let i = 0; i <= RESET_LIMITS.redeem.limit; i++) tries.push(code(await redeemResetLink(randomBytes(32).toString("base64url"), newPassword(), same, PREFIX)));
  check("10 submits per 15 minutes per client, the 11th RATE_LIMITED", tries.slice(0, 10).every((c) => c === "INVALID_LINK") && tries[10] === "RATE_LIMITED" && RESET_LIMITS.redeem.windowSeconds === 900, tries.join(","));
  const good = await createOperatorResetLink(owner2.email, PREFIX);
  check("...a limited client cannot use even a good link", code(await redeemResetLink(good.ok ? good.token : "", newPassword(), same, PREFIX)) === "RATE_LIMITED");
  check("...another client can", (await redeem(good.ok ? good.token : "", newPassword())).ok);
  const keys = await prisma.throttleBucket.findMany({ where: { key: { startsWith: PREFIX } }, select: { key: true } });
  check("no IP address in any throttle key", keys.length > 0 && keys.every((t) => !/198\.51\.100\./.test(t.key)));
}

async function run() {
  try {
    await main();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      for (const id of userIds) await prisma.verification.deleteMany({ where: { value: { startsWith: `${id}|` } } });
      await prisma.throttleBucket.deleteMany({ where: { key: { startsWith: PREFIX } } });
      const left = await purgeTestData(prisma, { restaurantIds, userIds });
      const extra = {
        links: (await Promise.all(userIds.map((id) => prisma.verification.count({ where: { value: { startsWith: `${id}|` } } })))).reduce((s, x) => s + x, 0),
        throttle: await prisma.throttleBucket.count({ where: { key: { startsWith: PREFIX } } }),
      };
      check("cleanup: zero throwaway rows left", Object.values({ ...left, ...extra }).every((x) => x === 0), JSON.stringify({ ...left, ...extra }));
    } catch (error) {
      failures++;
      reportFailure("cleanup", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  process.exit(failures > 0 ? 1 : 0);
}

run();
