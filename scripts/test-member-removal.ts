// Removing a team member (Gap 1): lib/member-removal-core.ts (removeMember, called directly) and, over HTTP
// through the REAL server action (scripts/action-form.ts, the JavaScript path), removeMember with every
// refusal, the removed person's open dashboard and the Team page.
//   npx tsx --env-file=.env scripts/test-member-removal.ts            core only
//   npx tsx scripts/with-server.ts scripts/test-member-removal.ts     + the HTTP part (needs a build)
// Throwaway data: restaurants tm-test-{a,b,d}-<hex>, users tm-<who>-<hex>@example.invalid (a removed user's
// email becomes removed-<id>@removed.invalid: cleanup goes by user id); cleanup in `finally` with proof of
// zero leftover rows (scripts/find-test-leftovers.ts knows these shapes).
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { removeMember, removedEmail } from "../lib/member-removal-core";
import { createInvitation } from "../lib/invitations-core";
import { acceptInvite } from "../lib/accept-invite";
import { listInventory } from "../lib/inventory-core";
import { countLeft, purgeTestData } from "./test-cleanup";
import { reportFailure, startStep } from "./test-report";
import { actionName, callAction, getPage, renderedActions, signIn } from "./action-form";

const BASE = process.env.BASE_URL;
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const suffix = randomBytes(4).toString("hex");
const mail = (who: string) => `tm-${who}-${suffix}@example.invalid`;
const restaurantIds: string[] = [];
const userIds: string[] = [];
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const code = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);
let ipN = 20;
const nextIp = () => `203.0.113.${ipN++}`; // documentation range (RFC 5737); one per sign-in (rate limiter)

type U = { id: string; email: string; password: string; name: string };
async function makeUser(who: string): Promise<U> {
  const password = randomBytes(18).toString("base64url");
  const name = `Tm ${who}`;
  const r = await auth.api.signUpEmail({ body: { name, email: mail(who), password } });
  userIds.push(r.user.id);
  return { id: r.user.id, email: mail(who), password, name };
}
async function makeRestaurant(label: "a" | "b" | "d", isDemo = false) {
  const r = await prisma.restaurant.create({ data: { name: `Tm ${label} ${suffix}`, slug: `tm-test-${label}-${suffix}`, isDemo } });
  restaurantIds.push(r.id);
  return r;
}
type Role = "OWNER" | "KITCHEN" | "WAITER";
const join = (u: U, restaurantId: string, role: Role) =>
  prisma.membership.create({ data: { userId: u.id, restaurantId, role }, select: { id: true } });
const memberCount = (userId: string, restaurantId?: string) => prisma.membership.count({ where: { userId, ...(restaurantId ? { restaurantId } : {}) } });
const sessionCount = (userId: string) => prisma.session.count({ where: { userId } });
const signInDb = (u: U) => auth.api.signInEmail({ body: { email: u.email, password: u.password } });
const signInWorks = async (email: string, password: string) => {
  try { await auth.api.signInEmail({ body: { email, password } }); return true; } catch { return false; }
};
// A staff page streams: a redirect() or notFound() after the first byte comes back as status 200 with these markers.
const toSignIn = (html: string) => /NEXT_REDIRECT;replace;\/en\/sign-in/.test(html) && /http-equiv="refresh" content="1;url=\/en\/sign-in"/.test(html);
const isNotFound = (html: string) => /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/.test(html);
const rowOf = (id: string) => prisma.user.findUnique({ where: { id }, select: { name: true, email: true, emailVerified: true } });

type R = { id: string; slug: string; isDemo: boolean };
type World = {
  a: R; b: R; d: R;
  owner: U; owner2: U; ownerb: U; kitchen: U; waiter: U; both: U; outsider: U; downer: U; dkitchen: U;
  m: Record<string, string>; // membership ids by "<who>:<a|b|d>"
};

async function setup(): Promise<World> {
  const a = await makeRestaurant("a");
  const b = await makeRestaurant("b");
  const d = await makeRestaurant("d", true);
  const owner = await makeUser("owner"), owner2 = await makeUser("owner2"), ownerb = await makeUser("ownerb");
  const kitchen = await makeUser("kitchen"), waiter = await makeUser("waiter"), both = await makeUser("both");
  const outsider = await makeUser("outsider"), downer = await makeUser("downer"), dkitchen = await makeUser("dkitchen");
  const m: Record<string, string> = {};
  const add = async (key: string, u: U, r: R, role: Role) => { m[key] = (await join(u, r.id, role)).id; };
  await add("owner:a", owner, a, "OWNER"); await add("owner2:a", owner2, a, "OWNER");
  await add("kitchen:a", kitchen, a, "KITCHEN"); await add("waiter:a", waiter, a, "WAITER");
  await add("both:a", both, a, "KITCHEN"); await add("both:b", both, b, "WAITER");
  await add("ownerb:b", ownerb, b, "OWNER"); await add("outsider:b", outsider, b, "KITCHEN");
  await add("downer:d", downer, d, "OWNER"); await add("dkitchen:d", dkitchen, d, "KITCHEN");
  return { a, b, d, owner, owner2, ownerb, kitchen, waiter, both, outsider, downer, dkitchen, m };
}

async function seedHistory(w: World) {
  // History that must survive the removal: stock movements by kitchen and by both, an accepted invitation
  // kitchen sent; plus pending invitations to kitchen's and both's emails in A and in B.
  const ing = await prisma.ingredient.create({ data: { restaurantId: w.a.id, name: `Tm flour ${suffix}`, unitKind: "MASS", displayUnit: "KG" } });
  for (const [who, u] of [["k", w.kitchen], ["b", w.both]] as const) {
    await prisma.stockMovement.create({ data: {
      restaurantId: w.a.id, ingredientId: ing.id, type: "RESTOCK", delta: BigInt(5000), createdById: u.id, idempotencyKey: `tm-${who}-${suffix}`,
    } });
  }
  await prisma.invitation.create({ data: {
    email: mail("old-accepted"), role: "KITCHEN", tokenHash: `tm-acc-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000),
    acceptedAt: new Date(), restaurantId: w.a.id, invitedById: w.kitchen.id,
  } });
  for (const [label, email, rid] of [["ka", w.kitchen.email, w.a.id], ["kb", w.kitchen.email, w.b.id], ["ba", w.both.email, w.a.id], ["bb", w.both.email, w.b.id]] as const) {
    await prisma.invitation.create({ data: {
      email, role: "WAITER", tokenHash: `tm-${label}-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000), restaurantId: rid, invitedById: w.owner.id,
    } });
  }
}
const pending = (restaurantId: string, email: string) => prisma.invitation.count({ where: { restaurantId, email, acceptedAt: null } });
const nameOnHistory = async (w: World) => (await listInventory(w.a.id)).flatMap((i) => i.movements.map((x) => x.createdBy));

async function testRefusals(w: World) {
  console.log("\n== removeMember (core): refusals change nothing");
  const before = await prisma.membership.count({ where: { restaurantId: { in: [w.a.id, w.b.id, w.d.id] } } });
  const r1 = await removeMember(w.a, w.owner.id, w.m["owner:a"]);
  check("an owner cannot remove themselves -> SELF", code(r1) === "SELF");
  check("an owner cannot remove another owner -> OWNER", code(await removeMember(w.a, w.owner.id, w.m["owner2:a"])) === "OWNER");
  check("...and the other owner cannot remove the first one -> OWNER", code(await removeMember(w.a, w.owner2.id, w.m["owner:a"])) === "OWNER");
  check("a membership id of ANOTHER restaurant -> NOT_FOUND", code(await removeMember(w.a, w.owner.id, w.m["outsider:b"])) === "NOT_FOUND");
  check("...even for B's owner's own id -> NOT_FOUND (A's owner cannot reach B)", code(await removeMember(w.a, w.owner.id, w.m["ownerb:b"])) === "NOT_FOUND");
  for (const bad of ["", "nope", "x".repeat(100), 123, null, undefined, { id: w.m["kitchen:a"] }]) {
    check(`membership id ${JSON.stringify(bad)?.slice(0, 20)} -> NOT_FOUND`, code(await removeMember(w.a, w.owner.id, bad)) === "NOT_FOUND");
  }
  check("a DEMO restaurant -> DEMO_RESTRICTED, member stays", code(await removeMember(w.d, w.downer.id, w.m["dkitchen:d"])) === "DEMO_RESTRICTED" && (await memberCount(w.dkitchen.id, w.d.id)) === 1);
  check("a restaurant lying about isDemo=false still cannot remove an OWNER", code(await removeMember({ id: w.d.id, isDemo: false }, w.downer.id, w.m["downer:d"])) === "SELF");
  const after = await prisma.membership.count({ where: { restaurantId: { in: [w.a.id, w.b.id, w.d.id] } } });
  check("every refusal left every membership in place", before === after, `${before} -> ${after}`);
}

async function testRemoveSingle(w: World) {
  console.log("\n== removeMember (core): a person with ONE restaurant");
  await signInDb(w.kitchen); await signInDb(w.kitchen);
  const sessionsBefore = await sessionCount(w.kitchen.id);
  check("setup: the person has two open sessions (two devices)", sessionsBefore >= 2, String(sessionsBefore));
  check("setup: history shows their name", (await nameOnHistory(w)).includes(w.kitchen.name));
  const r = await removeMember(w.a, w.owner.id, w.m["kitchen:a"]);
  check("owner removes the KITCHEN member -> ok, account wiped", r.ok && r.name === w.kitchen.name && r.accountWiped);
  check("membership gone", (await memberCount(w.kitchen.id)) === 0);
  check("ALL sessions revoked", (await sessionCount(w.kitchen.id)) === 0);
  check("sign-in methods (password) deleted", (await prisma.account.count({ where: { userId: w.kitchen.id } })) === 0);
  const row = await rowOf(w.kitchen.id);
  check("email swapped for the unusable one, not verified", row?.email === removedEmail(w.kitchen.id) && row.emailVerified === false);
  check("the NAME stays", row?.name === w.kitchen.name);
  check("the old email + password no longer sign in", !(await signInWorks(w.kitchen.email, w.kitchen.password)));
  check("history still shows their name (stock movement)", (await nameOnHistory(w)).includes(w.kitchen.name));
  check("the accepted invitation they sent is kept", (await prisma.invitation.count({ where: { tokenHash: `tm-acc-${suffix}`, invitedById: w.kitchen.id } })) === 1);
  check("pending invitation to their email in THIS restaurant deleted", (await pending(w.a.id, w.kitchen.email)) === 0);
  check("pending invitation to their email in ANOTHER restaurant kept", (await pending(w.b.id, w.kitchen.email)) === 1);
  check("a second click (same id) -> NOT_FOUND", code(await removeMember(w.a, w.owner.id, w.m["kitchen:a"])) === "NOT_FOUND");

  console.log("\n== removed person can be invited again");
  const inv = await createInvitation(w.a, w.owner.id, w.kitchen.email, "WAITER");
  check("invitation to the old email -> ok", inv.ok);
  if (!inv.ok) return;
  const fd = new FormData();
  fd.set("name", "Tm kitchen again"); fd.set("password", "correct-horse-1"); fd.set("confirm", "correct-horse-1");
  const acc = await acceptInvite(inv.token, fd);
  check("accepting it creates a fresh account on that email", acc.ok);
  const fresh = await prisma.user.findUnique({ where: { email: w.kitchen.email }, select: { id: true, memberships: { select: { restaurantId: true, role: true } } } });
  if (fresh) userIds.push(fresh.id);
  check("...a NEW user (not the old record), WAITER in A", Boolean(fresh) && fresh!.id !== w.kitchen.id && fresh!.memberships.length === 1 && fresh!.memberships[0].role === "WAITER");
  check("...the old history still shows the OLD name-only record", (await nameOnHistory(w)).includes(w.kitchen.name));
}

async function testRemoveTwoRestaurants(w: World) {
  console.log("\n== removeMember (core): a person in TWO restaurants keeps the other one");
  await signInDb(w.both); await signInDb(w.both);
  const r = await removeMember(w.a, w.owner.id, w.m["both:a"]);
  check("owner A removes them from A -> ok, account NOT wiped", r.ok && !r.accountWiped);
  check("membership in A gone, membership in B kept", (await memberCount(w.both.id, w.a.id)) === 0 && (await memberCount(w.both.id, w.b.id)) === 1);
  check("signed out EVERYWHERE (all sessions revoked)", (await sessionCount(w.both.id)) === 0);
  const row = await rowOf(w.both.id);
  check("email, name and password untouched", row?.email === w.both.email && row.name === w.both.name && (await prisma.account.count({ where: { userId: w.both.id } })) === 1);
  check("they can sign in again with the same password", await signInWorks(w.both.email, w.both.password));
  check("pending invitation to them in A deleted, in B kept", (await pending(w.a.id, w.both.email)) === 0 && (await pending(w.b.id, w.both.email)) === 1);
  check("history in A still shows their name", (await nameOnHistory(w)).includes(w.both.name));
  const r2 = await removeMember(w.b, w.ownerb.id, w.m["both:b"]);
  check("later removed from B too (their last restaurant) -> account wiped", r2.ok && r2.accountWiped && (await rowOf(w.both.id))?.email === removedEmail(w.both.id));
}

async function testRaces(w: World) {
  console.log("\n== removeMember (core): clicks at the same time");
  const racer = await makeUser("racer");
  const rm = (await join(racer, w.a.id, "KITCHEN")).id;
  const [x, y] = await Promise.all([removeMember(w.a, w.owner.id, rm), removeMember(w.a, w.owner2.id, rm)]);
  const codes = [code(x), code(y)].sort();
  check("two owners remove the same person at once -> exactly one ok, the other NOT_FOUND", codes[0] === "NOT_FOUND" && codes[1] === "ok", codes.join(","));
  check("...and the person ends removed and wiped", (await memberCount(racer.id)) === 0 && (await rowOf(racer.id))?.email === removedEmail(racer.id));

  for (let round = 1; round <= 3; round++) {
    const two = await makeUser(`two${round}`);
    const ma = (await join(two, w.a.id, "KITCHEN")).id;
    const mb = (await join(two, w.b.id, "WAITER")).id;
    await signInDb(two);
    const [ra, rb] = await Promise.all([removeMember(w.a, w.owner.id, ma), removeMember(w.b, w.ownerb.id, mb)]);
    const wiped = [ra, rb].filter((r) => r.ok && r.accountWiped).length;
    check(`round ${round}: removed from BOTH restaurants at once -> both ok, the account wiped exactly once`, ra.ok && rb.ok && wiped === 1, `${code(ra)},${code(rb)} wiped=${wiped}`);
    check(`round ${round}: ...nobody left, sessions gone, email unusable`, (await memberCount(two.id)) === 0 && (await sessionCount(two.id)) === 0 && (await rowOf(two.id))?.email === removedEmail(two.id));
  }
}

async function testHttp(w: World) {
  console.log("\n== HTTP: removeMember through the real server action");
  const base = BASE!;
  const cookie: Record<string, string> = {};
  for (const [k, u] of Object.entries({ owner: w.owner, owner2: w.owner2, ownerb: w.ownerb, waiter: w.waiter, outsider: w.outsider, downer: w.downer })) {
    cookie[k] = await signIn(base, ORIGIN, u.email, u.password, nextIp());
  }
  // fresh members for the HTTP part (the core part removed kitchen and both)
  const k2 = await makeUser("k2"), twin = await makeUser("twin"), spare = await makeUser("spare");
  const mk2 = (await join(k2, w.a.id, "KITCHEN")).id;
  const mTwinA = (await join(twin, w.a.id, "WAITER")).id;
  const mTwinB = (await join(twin, w.b.id, "KITCHEN")).id;
  const mSpare = (await join(spare, w.a.id, "KITCHEN")).id;
  cookie.k2 = await signIn(base, ORIGIN, k2.email, k2.password, nextIp());
  cookie.twinA = await signIn(base, ORIGIN, twin.email, twin.password, nextIp());
  cookie.twinB = await signIn(base, ORIGIN, twin.email, twin.password, nextIp());

  const team = `/en/kitchen/${w.a.slug}/team`;
  const page = await getPage(base, team, cookie.owner);
  const forms = renderedActions(page.html).filter((f) => actionName(f.id) === "removeMember");
  check("owner's team page renders Remove forms", page.status === 200 && forms.length > 0, `${page.status}, ${forms.length}`);
  if (forms.length === 0) return;
  const id = forms[0].id;
  const idsInPage = forms.map((f) => f.bound[1]);
  check("one form per member who may be removed (k2, twin, spare, waiter, the re-invited one), none for owners", forms.length === 5 && [mk2, mTwinA, mSpare, w.m["waiter:a"]].every((x) => idsInPage.includes(x)) && !idsInPage.includes(w.m["owner:a"]) && !idsInPage.includes(w.m["owner2:a"]), idsInPage.join(","));
  const send = (who: string | undefined, slug: string, membershipId: string) =>
    callAction({ base, path: team, cookie: who ? cookie[who] : undefined, id, bound: [slug, membershipId, null] });
  const stays = async (memberId: string) => (await prisma.membership.count({ where: { id: memberId } })) === 1;

  const refusals: [string, string | undefined, string, string, string][] = [
    ["a WAITER of A tries to remove a colleague", "waiter", w.a.slug, mk2, "NOT_ALLOWED"],
    ["an anonymous visitor", undefined, w.a.slug, mk2, "NOT_ALLOWED"],
    ["the owner of ANOTHER restaurant with A's slug", "ownerb", w.a.slug, mk2, "NOT_ALLOWED"],
    ["the owner of ANOTHER restaurant with B's slug and A's member id", "ownerb", w.b.slug, mk2, "NOT_FOUND"],
    ["owner A with A's slug and B's member id", "owner", w.a.slug, w.m["outsider:b"], "NOT_FOUND"],
    ["owner A removes themselves", "owner", w.a.slug, w.m["owner:a"], "SELF"],
    ["owner A removes the other owner", "owner", w.a.slug, w.m["owner2:a"], "OWNER"],
    ["owner A points the action at B's slug (not a member there)", "owner", w.b.slug, w.m["outsider:b"], "NOT_ALLOWED"],
    ["owner A points the action at a slug that does not exist", "owner", `nope-${suffix}`, mk2, "NOT_ALLOWED"],
    ["owner of the DEMO restaurant removes its kitchen member", "downer", w.d.slug, w.m["dkitchen:d"], "DEMO_RESTRICTED"],
  ];
  for (const [label, who, slug, mid, expect] of refusals) {
    const r = await send(who, slug, mid);
    const kept = (await prisma.membership.count()) >= 1 && (await stays(mk2)) && (await stays(w.m["owner:a"])) && (await stays(w.m["owner2:a"])) && (await stays(w.m["outsider:b"])) && (await stays(w.m["dkitchen:d"]));
    check(`${label} -> ${expect}, nobody removed`, r.text.includes(`"error":"${expect}"`) && kept, `${r.status} ${r.text.slice(0, 80)}`);
  }

  // an open dashboard of the person who will be removed
  const board = `/en/kitchen/${w.a.slug}`;
  const before = await getPage(base, board, cookie.k2);
  check("before: k2's open dashboard works (no redirect, no 404)", before.status === 200 && !toSignIn(before.html) && !isNotFound(before.html));
  const staffTeam = await getPage(base, team, cookie.k2);
  check("before: a staff member cannot open the team page (not found)", isNotFound(staffTeam.html) && !staffTeam.html.includes(k2.email));
  const ok = await send("owner", w.a.slug, mk2);
  check("owner A removes k2 -> ok", ok.text.includes('"ok":true') && !(await stays(mk2)), ok.text.slice(0, 80));
  const next = await getPage(base, board, cookie.k2);
  check("k2's next request with the OLD cookie -> redirected to sign-in (no dashboard)", toSignIn(next.html) && !isNotFound(next.html), String(next.status));
  const nextTeam = await getPage(base, team, cookie.k2);
  check("...and the team page too", toSignIn(nextTeam.html));
  const page2 = await getPage(base, team, cookie.owner);
  check("the team page no longer lists k2", !page2.html.includes(k2.email) && page2.status === 200);
  check("a second submit of the same form -> NOT_FOUND", (await send("owner", w.a.slug, mk2)).text.includes('"error":"NOT_FOUND"'));
  check("k2 cannot sign in with the old email", !(await signInWorks(k2.email, k2.password)));

  // a person in two restaurants
  const tBefore = await getPage(base, `/en/kitchen/${w.b.slug}`, cookie.twinB);
  check("before: twin works in B with their own session", tBefore.status === 200 && !toSignIn(tBefore.html) && !isNotFound(tBefore.html));
  const rt = await send("owner", w.a.slug, mTwinA);
  check("owner A removes twin from A -> ok", rt.text.includes('"ok":true') && !(await stays(mTwinA)));
  const tOld = await getPage(base, `/en/kitchen/${w.b.slug}`, cookie.twinB);
  check("twin's OLD session (open on a phone) is signed out in B too -> sign-in", toSignIn(tOld.html), String(tOld.status));
  cookie.twinNew = await signIn(base, ORIGIN, twin.email, twin.password, nextIp());
  check("twin signs in again with the same email + password", Boolean(cookie.twinNew));
  const tB = await getPage(base, `/en/kitchen/${w.b.slug}`, cookie.twinNew);
  check("...and still has full access to B", tB.status === 200 && !toSignIn(tB.html) && !isNotFound(tB.html));
  const tA = await getPage(base, board, cookie.twinNew);
  check("...but not to A (not found)", isNotFound(tA.html) && !toSignIn(tA.html));
  check("twin's membership in B untouched", await stays(mTwinB));

  // history on the page
  const inv = await getPage(base, `/en/kitchen/${w.a.slug}/inventory`, cookie.owner);
  check("owner's inventory page still renders (history with removed names)", inv.status === 200);
  void mSpare;
}

let cleanupFailed = false;
async function main() {
  try {
    startStep("setup");
    const w = await setup();
    await seedHistory(w);
    startStep("refusals");
    await testRefusals(w);
    startStep("remove single");
    await testRemoveSingle(w);
    startStep("remove two");
    await testRemoveTwoRestaurants(w);
    startStep("races");
    await testRaces(w);
    if (BASE) {
      startStep("http");
      await testHttp(w);
    } else {
      console.log("\nINFO  BASE_URL not set: HTTP part skipped (run through scripts/with-server.ts after a build)");
    }
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      const extra = await prisma.user.findMany({ where: { OR: [{ email: { startsWith: "tm-", endsWith: `-${suffix}@example.invalid` } }, { email: { startsWith: "removed-", endsWith: "@removed.invalid" }, id: { in: userIds } }] }, select: { id: true } });
      userIds.push(...extra.map((u) => u.id));
      await prisma.invitation.deleteMany({ where: { OR: [{ restaurantId: { in: restaurantIds } }, { email: { endsWith: `-${suffix}@example.invalid` } }] } });
      await purgeTestData(prisma, { restaurantIds, userIds: [...new Set(userIds)] });
      const left = await countLeft(prisma, restaurantIds, userIds);
      const leftInv = await prisma.invitation.count({ where: { OR: [{ restaurantId: { in: restaurantIds } }, { email: { endsWith: `-${suffix}@example.invalid` } }] } });
      const leftAcc = await prisma.account.count({ where: { userId: { in: userIds } } });
      const total = Object.values(left).reduce((x, y) => x + y, 0) + leftInv + leftAcc;
      console.log(`\nCleanup: ${restaurantIds.length} restaurants, ${new Set(userIds).size} users; leftover rows ${total}`);
      if (total !== 0) cleanupFailed = true;
    } catch (error) {
      cleanupFailed = true;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed${cleanupFailed ? "; CLEANUP FAILED" : ""}.`);
  if (failures > 0 || cleanupFailed) process.exit(1);
}

main();
