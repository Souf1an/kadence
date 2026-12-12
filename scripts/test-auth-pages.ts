// Sign-in and invitation pages (auth slice 4, Dec 12): the rules the redesign promised, checked over HTTP against a
// local production server, plus safeNext() as a unit:
//
//   npx tsx scripts/with-server.ts scripts/test-auth-pages.ts
//
// - safeNext: only /{en|fr|ar}/invite/{43-char token} is accepted; everything else (other paths, other hosts,
//   protocol-relative, encoded tricks, a wrong token length) is refused;
// - the sign-in page (en, fr, ar): visible labels tied to their inputs, email type="email" autocomplete="username",
//   password autocomplete="current-password", no sign-up link and no reset link (accounts come from invitations);
// - the same answer (status, code, message) for an unknown email and a wrong password;
// - the sign-in limit (production only): the 4th try within 10 s from one address answers 429 with X-Retry-After,
//   which the form turns into its countdown;
// - the invitation create form: the password rule is tied to the password field (aria-describedby).
// Throwaway: one account and one restaurant + invitation, all removed at the end with proof of zero leftovers.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { safeNext, inviteSignInHref } from "../lib/safe-next";
import { createInvitation } from "../lib/invitations-core";

const BASE = process.env.BASE_URL;
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const TEST_IP_PREFIX = "203.0.113."; // documentation range (RFC 5737)
let ipN = 140;
const nextIp = () => `${TEST_IP_PREFIX}${ipN++}`;
const suffix = randomBytes(4).toString("hex");
const SignIn = (l: string) => (JSON.parse(readFileSync(`messages/${l}.json`, "utf8")) as { SignIn: Record<string, string> }).SignIn;

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

function testSafeNext() {
  console.log("== safeNext (unit)");
  const token = randomBytes(32).toString("base64url");
  for (const l of ["en", "fr", "ar"]) check(`accepts /${l}/invite/{43-char token}`, safeNext(`/${l}/invite/${token}`) === `/${l}/invite/${token}`);
  check("inviteSignInHref builds a link whose next passes safeNext",
    safeNext(decodeURIComponent(new URL(inviteSignInHref("fr", token), "http://x").searchParams.get("next") ?? "")) === `/fr/invite/${token}`);
  const refused: [string, unknown][] = [
    ["the board", "/en/kitchen"],
    ["another host", `https://evil.example/en/invite/${token}`],
    ["protocol-relative", `//evil.example/en/invite/${token}`],
    ["backslash trick", `/\\evil.example/en/invite/${token}`],
    ["a 32-char token", `/en/invite/${randomBytes(24).toString("base64url")}`],
    ["a 44-char token", `/en/invite/${token}A`],
    ["an unknown locale", `/de/invite/${token}`],
    ["a trailing slash", `/en/invite/${token}/`],
    ["a query string", `/en/invite/${token}?x=1`],
    ["a fragment", `/en/invite/${token}#x`],
    ["dot segments", `/en/invite/../kitchen/${token.slice(0, 40)}`],
    ["percent-encoded slash", `/en/invite%2F${token}`],
    ["javascript:", "javascript:alert(1)"],
    ["empty", ""],
    ["not a string", ["/en/invite/" + token]],
    ["null", null],
    ["too long", `/en/invite/${token}${"a".repeat(64)}`],
  ];
  for (const [label, v] of refused) check(`refuses ${label}`, safeNext(v as string) === null);
}

async function signInRaw(email: string, password: string, ip: string) {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip },
    body: JSON.stringify({ email, password }),
  });
  const text = await r.text();
  let body: { code?: string; message?: string } = {};
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, code: body.code, message: body.message, retry: r.headers.get("x-retry-after"), setCookie: r.headers.getSetCookie().length };
}

async function testSignInPage() {
  console.log("\n== The sign-in page");
  for (const l of ["en", "fr", "ar"]) {
    const r = await fetch(`${BASE}/${l}/sign-in`);
    const html = await r.text();
    const input = (id: string) => new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
    const email = input("email");
    const password = input("password");
    const M = SignIn(l);
    check(`${l}: 200, dir=${l === "ar" ? "rtl" : "ltr"}`, r.status === 200 && new RegExp(`<html[^>]*dir="${l === "ar" ? "rtl" : "ltr"}"`).test(html));
    check(`${l}: email field type="email", autocomplete="username"`, /type="email"/.test(email) && /autoComplete="username"|autocomplete="username"/.test(email), email);
    check(`${l}: password field autocomplete="current-password", type="password" by default`, /autocomplete="current-password"/i.test(password) && /type="password"/.test(password), password);
    check(`${l}: both fields have a visible label tied to them`, /<label[^>]*for="email"/.test(html) && /<label[^>]*for="password"/.test(html)
      && html.includes(`>${M.email}</label>`) && html.includes(`>${M.password}</label>`));
    check(`${l}: the show/hide control is a button with a name and aria-pressed="false"`, /<button[^>]*class="a-toggle"[^>]*aria-pressed="false"[^>]*aria-label="[^"]+"|<button[^>]*aria-pressed="false"[^>]*class="a-toggle"/.test(html)
      || /<button(?=[^>]*a-toggle)(?=[^>]*aria-pressed="false")(?=[^>]*aria-label="[^"]+")[^>]*>/.test(html));
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    check(`${l}: no sign-up link and no reset-password link`, !hrefs.some((h) => /sign-?up|register|reset|forgot/i.test(h)), hrefs.filter((h) => /sign-?up|register|reset|forgot/i.test(h)).join(" "));
    check(`${l}: the demo link points at the landing's demo section`, hrefs.includes(`/${l}#demo`));
  }
}

async function testGenericError(user: { email: string; password: string }) {
  console.log("\n== The same answer for an unknown email and a wrong password");
  const unknown = await signInRaw(`nobody-${suffix}@example.invalid`, "a wrong password 1", nextIp());
  const wrong = await signInRaw(user.email, "a wrong password 1", nextIp());
  check("unknown email -> 401, no session cookie", unknown.status === 401 && unknown.setCookie === 0, `${unknown.status}`);
  check("wrong password -> the same status, code and message", wrong.status === unknown.status && wrong.code === unknown.code && wrong.message === unknown.message,
    `${wrong.status}/${wrong.code} vs ${unknown.status}/${unknown.code}`);
  const right = await signInRaw(user.email, user.password, nextIp());
  check("the right password -> 200 with a session cookie (the account works)", right.status === 200 && right.setCookie > 0, `${right.status}`);
}

async function testRateLimit() {
  console.log("\n== The sign-in limit (3 per 10 s per address)");
  const ip = nextIp();
  const answers = [];
  for (let i = 0; i < 4; i++) answers.push(await signInRaw(`nobody-${suffix}@example.invalid`, "a wrong password 1", ip));
  check("tries 1 to 3 -> 401", answers.slice(0, 3).every((a) => a.status === 401), answers.map((a) => a.status).join(","));
  const retry = Number(answers[3].retry);
  check("try 4 -> 429 with X-Retry-After between 1 and 10 s", answers[3].status === 429 && retry >= 1 && retry <= 10, `${answers[3].status} retry=${answers[3].retry}`);
  const other = await signInRaw(`nobody-${suffix}@example.invalid`, "a wrong password 1", nextIp());
  check("another address is not affected", other.status === 401, `${other.status}`);
  for (const l of ["en", "fr", "ar"]) {
    const M = SignIn(l);
    check(`${l}: the limit and countdown texts exist and carry {seconds}`, Boolean(M.limited) && /\{seconds\}/.test(M.retryIn ?? ""));
  }
}

async function testInviteForm(ownerId: string) {
  console.log("\n== The invitation create form");
  const r = await prisma.restaurant.create({ data: { name: `Auth pages ${suffix}`, slug: `auth-pages-${suffix}`, isDemo: false } });
  const inv = await createInvitation(r, ownerId, `auth-pages-new-${suffix}@example.invalid`, "WAITER");
  if (!inv.ok) throw new Error(`setup: ${inv.error}`);
  check("a real invitation token is 43 characters (what safeNext expects)", inv.token.length === 43 && safeNext(`/en/invite/${inv.token}`) !== null);
  for (const l of ["en", "ar"]) {
    const html = await (await fetch(`${BASE}/${l}/invite/${inv.token}`)).text();
    const input = (id: string) => new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
    check(`${l}: name, password and confirm have visible labels`, ["name", "password", "confirm"].every((id) => new RegExp(`<label[^>]*for="${id}"`).test(html)));
    check(`${l}: the password rule is shown before typing and tied to the password field`, /id="password-rule"/.test(html) && /aria-describedby="password-rule"/.test(input("password")), input("password"));
    check(`${l}: name autocomplete="name", both passwords autocomplete="new-password", length limits on the fields`,
      /autocomplete="name"/i.test(input("name")) && /autocomplete="new-password"/i.test(input("password")) && /autocomplete="new-password"/i.test(input("confirm"))
      && /maxLength="128"|maxlength="128"/.test(input("password")) && /maxLength="80"|maxlength="80"/.test(input("name")));
  }
  return r.id;
}

async function main() {
  if (!BASE) throw new Error("BASE_URL missing: run through scripts/with-server.ts");
  let userId: string | undefined;
  let restaurantId: string | undefined;
  try {
    testSafeNext();
    await testSignInPage();
    const password = randomBytes(18).toString("base64url");
    const email = `auth-pages-${suffix}@example.invalid`;
    userId = (await auth.api.signUpEmail({ body: { name: "Auth pages", email, password } })).user.id;
    await testGenericError({ email, password });
    await testRateLimit();
    restaurantId = await testInviteForm(userId);
  } finally {
    if (restaurantId) {
      await prisma.invitation.deleteMany({ where: { restaurantId } });
      await prisma.restaurant.deleteMany({ where: { id: restaurantId } });
    }
    if (userId) {
      await prisma.session.deleteMany({ where: { userId } });
      await prisma.account.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });
    const left = {
      users: userId ? await prisma.user.count({ where: { id: userId } }) : 0,
      restaurants: restaurantId ? await prisma.restaurant.count({ where: { id: restaurantId } }) : 0,
      rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: TEST_IP_PREFIX } } }),
    };
    const clean = Object.values(left).every((n) => n === 0);
    console.log(`\ncleanup ${clean ? "OK" : "LEFTOVERS"} ${JSON.stringify(left)}`);
    if (!clean) failures++;
    await prisma.$disconnect();
  }
  console.log(`${checks - failures} of ${checks} checks passed.`);
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
