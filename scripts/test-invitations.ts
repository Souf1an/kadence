// Invitations: lib/invitations-core.ts (createInvitation), lib/accept-invite.ts (acceptInvite, called
// directly: it uses no request APIs) and, over HTTP through the REAL server actions (scripts/action-form.ts,
// no-JavaScript form posts), createInvite, revokeInvite and joinInvite with their permission checks.
//   npx tsx --env-file=.env scripts/test-invitations.ts            core + acceptInvite
//   npx tsx scripts/with-server.ts scripts/test-invitations.ts     + the HTTP part (needs a build)
// Throwaway data: restaurants inv-test-{a,b,d}-<hex>, users inv-<role>-<hex>@example.invalid; cleanup in
// `finally` with proof of zero leftover rows (scripts/find-test-leftovers.ts knows these shapes).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { createInvitation } from "../lib/invitations-core";
import { acceptInvite } from "../lib/accept-invite";
import { findValidInvitation, hashToken } from "../lib/invite-token";
import { countLeft, purgeTestData } from "./test-cleanup";
import { reportFailure, startStep } from "./test-report";
import { actionName, callAction, getPage, renderedActions, signIn } from "./action-form";

const BASE = process.env.BASE_URL;
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const suffix = randomBytes(4).toString("hex");
const mail = (who: string) => `inv-${who}-${suffix}@example.invalid`;
const restaurantIds: string[] = [];
const userIds: string[] = [];
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);
let ipN = 100;
const nextIp = () => `203.0.113.${ipN++}`; // documentation range (RFC 5737); one per sign-in (rate limiter)

async function makeUser(who: string) {
  const password = randomBytes(18).toString("base64url");
  const r = await auth.api.signUpEmail({ body: { name: `Inv ${who}`, email: mail(who), password } });
  userIds.push(r.user.id);
  return { id: r.user.id, email: mail(who), password };
}
async function makeRestaurant(label: "a" | "b" | "d", isDemo = false) {
  const r = await prisma.restaurant.create({ data: { name: `Inv ${label} ${suffix}`, slug: `inv-test-${label}-${suffix}`, isDemo } });
  restaurantIds.push(r.id);
  return r;
}
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const pendingFor = (restaurantId: string, email: string) =>
  prisma.invitation.count({ where: { restaurantId, email, acceptedAt: null } });

async function testCore(a: { id: string; isDemo: boolean }, d: { id: string; isDemo: boolean }, ownerId: string, kitchenEmail: string) {
  console.log("\n== createInvitation (core)");
  const r1 = await createInvitation(a, ownerId, mail("dup"), "KITCHEN");
  check("valid email + KITCHEN -> ok with a 43-character token", r1.ok && r1.token.length === 43);
  if (!r1.ok) return;
  const row = await prisma.invitation.findFirst({ where: { restaurantId: a.id, email: mail("dup") } });
  check("only the SHA-256 hash of the token is stored (never the token itself)",
    row?.tokenHash === hashToken(r1.token) && row.tokenHash !== r1.token && !JSON.stringify(row).includes(r1.token));
  const r2 = await createInvitation(a, ownerId, mail("dup").toUpperCase(), "WAITER");
  check("same email again (any case) -> ok, and it REPLACES the pending invitation", r2.ok && (await pendingFor(a.id, mail("dup"))) === 1);
  check("...the old link no longer works, the new one does",
    (await findValidInvitation(r1.token)) === null && r2.ok && (await findValidInvitation(r2.token))?.role === "WAITER");
  check("an email that is already a member -> ALREADY_MEMBER", err(await createInvitation(a, ownerId, kitchenEmail, "WAITER")) === "ALREADY_MEMBER");
  check("a @demo.invalid email -> DEMO_RESTRICTED", err(await createInvitation(a, ownerId, `someone-${suffix}@demo.invalid`, "KITCHEN")) === "DEMO_RESTRICTED");
  for (const role of ["OWNER", "", "ADMIN", "kitchen"]) {
    check(`role "${role}" -> CHOOSE_ROLE (only KITCHEN and WAITER can be invited)`, err(await createInvitation(a, ownerId, mail("role"), role)) === "CHOOSE_ROLE");
  }
  for (const bad of ["", "not-an-email", "a@b", " @x.invalid"]) {
    check(`email "${bad}" -> INVALID_EMAIL`, err(await createInvitation(a, ownerId, bad, "KITCHEN")) === "INVALID_EMAIL");
  }
  check("a demo restaurant -> DEMO_RESTRICTED, nothing stored",
    err(await createInvitation(d, ownerId, mail("demo"), "KITCHEN")) === "DEMO_RESTRICTED" && (await prisma.invitation.count({ where: { restaurantId: d.id } })) === 0);
  check("refused attempts stored nothing", (await prisma.invitation.count({ where: { restaurantId: a.id, email: { in: [mail("role"), kitchenEmail] } } })) === 0);
}

async function testAccept(a: { id: string; slug: string; isDemo: boolean }, d: { id: string; isDemo: boolean }, ownerId: string) {
  console.log("\n== acceptInvite (new account)");
  const inv = await createInvitation(a, ownerId, mail("new"), "WAITER");
  if (!inv.ok) throw new Error(`setup: ${inv.error}`);
  const good = { name: "New Person", password: "correct-horse-1", confirm: "correct-horse-1" };
  check("name too short -> NAME_REQUIRED", err(await acceptInvite(inv.token, form({ ...good, name: "x" }))) === "NAME_REQUIRED");
  check("password under 8 characters -> PASSWORD_LENGTH", err(await acceptInvite(inv.token, form({ ...good, password: "short", confirm: "short" }))) === "PASSWORD_LENGTH");
  check("passwords differ -> PASSWORD_MISMATCH", err(await acceptInvite(inv.token, form({ ...good, confirm: "something-else" }))) === "PASSWORD_MISMATCH");
  check("...and those refusals did not use up the invitation", (await findValidInvitation(inv.token)) !== null);
  check("a wrong token -> INVITE_INVALID", err(await acceptInvite(randomBytes(32).toString("base64url"), form(good))) === "INVITE_INVALID");
  // The form's own email is ignored: the account always gets the INVITED email.
  const ok = await acceptInvite(inv.token, form({ ...good, email: mail("attacker") }));
  check("valid token + valid form -> ok, for the invited email", ok.ok && ok.email === mail("new") && ok.slug === a.slug);
  const user = await prisma.user.findUnique({ where: { email: mail("new") } });
  if (user) userIds.push(user.id);
  check("an email sent in the form is never used (no account for it)", (await prisma.user.count({ where: { email: mail("attacker") } })) === 0);
  const m = user ? await prisma.membership.findFirst({ where: { userId: user.id, restaurantId: a.id } }) : null;
  check("membership created with the INVITED role (WAITER)", m?.role === "WAITER");
  check("the invitation is marked accepted", (await prisma.invitation.findFirst({ where: { tokenHash: hashToken(inv.token) } }))?.acceptedAt !== null);
  check("single use: the same link again -> INVITE_INVALID", err(await acceptInvite(inv.token, form(good))) === "INVITE_INVALID");
  const s = await auth.api.signInEmail({ body: { email: mail("new"), password: good.password }, asResponse: true });
  check("the new account can sign in with its password", s.status === 200);

  console.log("\n== acceptInvite (refusals)");
  const exp = await createInvitation(a, ownerId, mail("expired"), "KITCHEN");
  if (!exp.ok) throw new Error(`setup: ${exp.error}`);
  await prisma.invitation.updateMany({ where: { tokenHash: hashToken(exp.token) }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  check("an expired invitation -> INVITE_INVALID, no account created",
    err(await acceptInvite(exp.token, form(good))) === "INVITE_INVALID" && (await prisma.user.count({ where: { email: mail("expired") } })) === 0);
  const existing = await makeUser("exists");
  const ex = await createInvitation(a, ownerId, existing.email, "KITCHEN");
  if (!ex.ok) throw new Error(`setup: ${ex.error}`);
  check("the invited email already has an account -> ACCOUNT_EXISTS, invitation kept for joinInvite",
    err(await acceptInvite(ex.token, form(good))) === "ACCOUNT_EXISTS" && (await findValidInvitation(ex.token)) !== null);
  // A demo restaurant's invitation (inserted directly: the core refuses to create one) -> refused.
  const demoToken = randomBytes(32).toString("base64url");
  await prisma.invitation.create({ data: { restaurantId: d.id, email: mail("demoacc"), role: "KITCHEN", tokenHash: hashToken(demoToken), expiresAt: new Date(Date.now() + 86_400_000), invitedById: ownerId } });
  check("an invitation into a demo restaurant -> DEMO_RESTRICTED, no account created",
    err(await acceptInvite(demoToken, form(good))) === "DEMO_RESTRICTED" && (await prisma.user.count({ where: { email: mail("demoacc") } })) === 0);
}

async function testHttp(a: { id: string; slug: string; isDemo: boolean }, b: { id: string; slug: string }, users: Record<string, { id: string; email: string; password: string }>) {
  console.log("\n== HTTP: createInvite / revokeInvite / joinInvite through the real server actions");
  const base = BASE!;
  const cookies: Record<string, string> = {};
  for (const who of ["owner", "ownerb", "kitchen", "join", "other"]) cookies[who] = await signIn(base, ORIGIN, users[who].email, users[who].password, nextIp());
  const team = `/en/kitchen/${a.slug}/team`;

  // createInvite (owner A, from the rendered form)
  const page = await getPage(base, team, cookies.owner);
  const create = renderedActions(page.html).find((x) => x.fields.includes("email") && x.fields.includes("role"));
  check("owner A's team page renders the invite form", page.status === 200 && Boolean(create));
  if (!create) return;
  // The JavaScript path (Next-Action header), what every real browser sends: no-JS posts are refused by
  // proxy.ts (scripts/test-action-post-guard.ts covers that refusal).
  const created = await callAction({ base, path: team, cookie: cookies.owner, id: create.id, bound: create.bound, fields: { email: mail("http"), role: "KITCHEN" } });
  const link = /\/invite\/([A-Za-z0-9_-]{43})/.exec(created.text)?.[1];
  check("owner A creates an invitation: the response shows the link once", created.status === 200 && Boolean(link), String(created.status));
  check("...and the stored hash matches that link", Boolean(link) && (await prisma.invitation.count({ where: { restaurantId: a.id, email: mail("http"), tokenHash: hashToken(link!) } })) === 1);

  // The same action replayed with other identities, or pointed at another restaurant: nothing stored.
  const tries: [string, string | undefined, unknown[], string][] = [
    ["owner of ANOTHER restaurant replays A's form", cookies.ownerb, create.bound, mail("x1")],
    ["a KITCHEN member of A replays the form", cookies.kitchen, create.bound, mail("x2")],
    ["anonymous replays the form", undefined, create.bound, mail("x3")],
    ["owner A points the action at restaurant B's slug", cookies.owner, [b.slug, ...create.bound.slice(1)], mail("x4")],
  ];
  for (const [label, cookie, bound, email] of tries) {
    const r = await callAction({ base, path: team, cookie, id: create.id, bound, fields: { email, role: "KITCHEN" } });
    const stored = await prisma.invitation.count({ where: { email } });
    check(`${label} -> refused, nothing stored`, stored === 0 && !/\/invite\/[A-Za-z0-9_-]{43}/.test(r.text), `${r.status}, ${stored} row(s)`);
  }

  // revokeInvite: capture the revoke form, then replay it with the wrong identities first.
  const page2 = await getPage(base, team, cookies.owner);
  const revoke = renderedActions(page2.html).find((x) => actionName(x.id) === "revokeInvite" && x.bound.some((v) => typeof v === "string" && v.length > 10 && v !== a.slug));
  check("the team page renders a Cancel-invitation form for the pending invitation", Boolean(revoke));
  if (!revoke) return;
  const revokedId = revoke.bound[1] as string;
  for (const [label, cookie, bound] of [
    ["owner of ANOTHER restaurant", cookies.ownerb, revoke.bound],
    ["a KITCHEN member of A", cookies.kitchen, revoke.bound],
    ["anonymous", undefined, revoke.bound],
    ["owner B with B's own slug", cookies.ownerb, [b.slug, revokedId]],
  ] as [string, string | undefined, unknown[]][]) {
    await callAction({ base, path: team, cookie, id: revoke.id, bound });
    check(`revoke by ${label} -> the invitation stays`, (await prisma.invitation.count({ where: { id: revokedId } })) === 1);
  }
  await callAction({ base, path: team, cookie: cookies.owner, id: revoke.id, bound: revoke.bound });
  check("revoke by owner A -> the invitation is gone", (await prisma.invitation.count({ where: { id: revokedId } })) === 0);
  // An ACCEPTED invitation is never revoked (it is history).
  const accepted = await prisma.invitation.findFirst({ where: { restaurantId: a.id, acceptedAt: { not: null } }, select: { id: true } });
  if (accepted) {
    await callAction({ base, path: team, cookie: cookies.owner, id: revoke.id, bound: [a.slug, accepted.id] });
    check("revoke of an ACCEPTED invitation -> kept", (await prisma.invitation.count({ where: { id: accepted.id } })) === 1);
  }

  // joinInvite: an EXISTING account joins only when its signed-in email equals the invitation's.
  const inv = await createInvitation(a, users.owner.id, users.join.email, "KITCHEN");
  if (!inv.ok) throw new Error(`setup: ${inv.error}`);
  const path = `/en/invite/${inv.token}`;
  const other = await getPage(base, path, cookies.other);
  check("a signed-in user with ANOTHER email sees no join form", renderedActions(other.html).length === 0);
  const mine = await getPage(base, path, cookies.join);
  const join = renderedActions(mine.html)[0];
  check("the invited user (same email, signed in) sees the join form", Boolean(join));
  if (!join) return;
  const replay = await callAction({ base, path, cookie: cookies.other, id: join.id, bound: join.bound });
  check("the join action replayed by the user with ANOTHER email -> no membership, invitation still pending",
    (await prisma.membership.count({ where: { userId: users.other.id, restaurantId: a.id } })) === 0 && (await findValidInvitation(inv.token)) !== null, `${replay.status} ${replay.actionRedirect ?? ""}`);
  const anon = await callAction({ base, path, id: join.id, bound: join.bound });
  check("the join action called anonymously -> nothing joined, invitation still pending", (await findValidInvitation(inv.token)) !== null, `${anon.status} ${anon.actionRedirect ?? ""}`);
  const joined = await callAction({ base, path, cookie: cookies.join, id: join.id, bound: join.bound });
  const m = await prisma.membership.findFirst({ where: { userId: users.join.id, restaurantId: a.id } });
  check("the invited user joins: membership with the invited role (KITCHEN), redirected to the board",
    m?.role === "KITCHEN" && joined.status === 200 && (joined.actionRedirect ?? "").split(";")[0].endsWith(`/kitchen/${a.slug}`), `${joined.status} ${joined.actionRedirect ?? ""}`);
  check("...and the invitation is used up (single use)", (await findValidInvitation(inv.token)) === null);

  await testPageStates(a, users, cookies, inv.token);
}

// The invitation page's states (auth slice 3, Dec 12): lookupInvitation chooses the words; the actions keep their
// own checks (above). Texts come from messages/en.json, so a copy change does not break the test.
async function testPageStates(a: { id: string; slug: string; isDemo: boolean }, users: Record<string, { id: string; email: string; password: string }>, cookies: Record<string, string>, usedToken: string) {
  console.log("\n== HTTP: the invitation page's states");
  const base = BASE!;
  const M = JSON.parse(readFileSync("messages/en.json", "utf8")).Invite as Record<string, string>;
  const text = (html: string) =>
    html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ")
      .replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ");
  const restaurant = (await prisma.restaurant.findUniqueOrThrow({ where: { id: a.id }, select: { name: true } })).name;
  const fresh = async (who: string) => {
    const r = await createInvitation(a, users.owner.id, mail(who), "KITCHEN");
    if (!r.ok) throw new Error(`setup: ${r.error}`);
    return r.token;
  };
  const noForm = (html: string) => renderedActions(html).length === 0 && !/name="password"/.test(html);

  const used = await getPage(base, `/en/invite/${usedToken}`);
  check("used invitation -> 'already used' page with the restaurant and the invited email, no form",
    text(used.html).includes(M.usedTitle) && text(used.html).includes(restaurant) && text(used.html).includes(users.join.email) && noForm(used.html));

  const lateToken = await fresh("late");
  await prisma.invitation.update({ where: { tokenHash: hashToken(lateToken) }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  const late = await getPage(base, `/en/invite/${lateToken}`);
  check("expired invitation -> 'expired' page naming the restaurant, no form", text(late.html).includes(M.expiredTitle) && text(late.html).includes(restaurant) && noForm(late.html));

  const goneToken = await fresh("gone");
  await prisma.invitation.delete({ where: { tokenHash: hashToken(goneToken) } });
  const gone = await getPage(base, `/en/invite/${goneToken}`);
  check("revoked (deleted) invitation -> 'link doesn't work', NO restaurant name, no form", text(gone.html).includes(M.invalidTitle) && !text(gone.html).includes(restaurant) && noForm(gone.html));
  const bad = await getPage(base, "/en/invite/not-a-token");
  check("malformed token -> the same invalid page", bad.status === 200 && text(bad.html).includes(M.invalidTitle) && noForm(bad.html));

  const newToken = await fresh("fresh");
  const asOther = await getPage(base, `/en/invite/${newToken}`, cookies.other);
  const otherLead = text(asOther.html);
  check("signed in as ANOTHER account -> 'for another account' page with both addresses, no action, no create form",
    otherLead.includes(M.otherTitle) && otherLead.includes(users.other.email) && otherLead.includes(mail("fresh")) && noForm(asOther.html));

  const anon = await getPage(base, `/en/invite/${newToken}`);
  const html = anon.html;
  check("signed out, no account -> the create form: name + 2 x new-password, the rule tied to the password field",
    text(html).includes(M.createTitle) && (html.match(/autoComplete="new-password"|autocomplete="new-password"/g) ?? []).length === 2 && /id="password-rule"/.test(html) && /aria-describedby="password-rule"/.test(html) && /autocomplete="name"/i.test(html));
  check("...the invited email is shown, never an input", text(html).includes(mail("fresh")) && !/<input[^>]*name="email"/.test(html));

  const haveInv = await createInvitation(a, users.owner.id, users.other.email, "WAITER");
  if (!haveInv.ok) throw new Error(`setup: ${haveInv.error}`);
  const have = await getPage(base, `/en/invite/${haveInv.token}`);
  check("signed out, an account exists -> 'sign in to join' linking to sign-in with a safe return to this invitation",
    text(have.html).includes(M.haveTitle) && have.html.includes(`href="/en/sign-in?next=%2Fen%2Finvite%2F${haveInv.token}"`) && noForm(have.html));
  const asSame = await getPage(base, `/en/invite/${haveInv.token}`, cookies.other);
  check("...and signed in as that account -> the join form", renderedActions(asSame.html).length === 1 && text(asSame.html).includes(M.joinLead.split("<")[0].trim()));
}

async function main() {
  let cleanupFailed = false;
  try {
    startStep("setup");
    const a = await makeRestaurant("a");
    const b = await makeRestaurant("b");
    const d = await makeRestaurant("d", true);
    const users = {
      owner: await makeUser("owner"), ownerb: await makeUser("ownerb"), kitchen: await makeUser("kitchen"),
      join: await makeUser("join"), other: await makeUser("other"),
    };
    await prisma.membership.createMany({ data: [
      { userId: users.owner.id, restaurantId: a.id, role: "OWNER" },
      { userId: users.ownerb.id, restaurantId: b.id, role: "OWNER" },
      { userId: users.kitchen.id, restaurantId: a.id, role: "KITCHEN" },
    ] });
    startStep("core");
    await testCore(a, d, users.owner.id, users.kitchen.email);
    startStep("acceptInvite");
    await testAccept(a, d, users.owner.id);
    if (BASE) {
      startStep("http");
      await testHttp(a, b, users);
    } else {
      console.log("\nINFO  BASE_URL not set: HTTP part skipped (run through scripts/with-server.ts after a build)");
    }
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      const extra = await prisma.user.findMany({ where: { email: { startsWith: "inv-", endsWith: `-${suffix}@example.invalid` } }, select: { id: true } });
      userIds.push(...extra.map((u) => u.id));
      await purgeTestData(prisma, { restaurantIds, userIds: [...new Set(userIds)] });
      const left = await countLeft(prisma, restaurantIds, userIds);
      const leftInv = await prisma.invitation.count({ where: { OR: [{ restaurantId: { in: restaurantIds } }, { email: { endsWith: `-${suffix}@example.invalid` } }] } });
      const total = Object.values(left).reduce((x, y) => x + y, 0) + leftInv;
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
