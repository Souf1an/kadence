// Tests for step 17b: landing page, one-click demo sign-in (/api/demo-login), throttle, contact.
//
//   npx tsx --env-file=.env scripts/test-landing.ts           core checks only (DB + pure)
//   npx tsx scripts/with-server.ts scripts/test-landing.ts    + HTTP checks (needs a build)
//   npx tsx scripts/with-server.ts --server-env DEMO_PASSWORD=<too short or wrong> scripts/test-landing.ts
//                                                              "demo unavailable" mode (server only)
// Contact: the expected contact items come from THIS process's NEXT_PUBLIC_CONTACT_* variables,
// which must match the ones the build saw (NEXT_PUBLIC_ values are inlined at build time). Run once
// after a build with the fake values set in the shell, once after a build with none.
//
// Throwaway data: throttle rows under a random prefix (core) and the HTTP run's own buckets, plus
// the demo sessions this test creates; all deleted at the end with proof of zero leftovers. Needs
// the demo restaurant to be seeded (npm run demo:seed); never seeds it itself. Never prints secrets.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { DEMO_CONFIG } from "../lib/demo-config";
import { isWhatsappEnabled, mailtoHref, parseContact, telHref, whatsappHref } from "../lib/contact";
import { ORG_NAME } from "../lib/brand";
import { composeContactMessage } from "../lib/contact-message";
import { createTranslator } from "next-intl";
import { getAppUrl } from "../lib/app-url";
import { tableUrl } from "../lib/qr";
import {
  DEMO_LOGIN_LIMITS,
  cleanupThrottleBuckets,
  clientIpFrom,
  demoLoginAllowed,
  demoLoginKeys,
  hashClientIp,
  normalizeIp,
  takeToken,
} from "../lib/throttle";

const BASE = process.env.BASE_URL?.replace(/\/+$/, "");
const OVERRIDES = (process.env.WITH_SERVER_ENV_NAMES ?? "").split(",").filter(Boolean);
const UNAVAILABLE_MODE = OVERRIDES.includes("DEMO_PASSWORD");
const LOCALES = ["en", "fr", "ar"] as const;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PREFIX = `test-landing-${randomBytes(4).toString("hex")}`;
const createdSessionTokens: string[] = [];
const httpBucketKeys = new Set<string>();

// ---------------------------------------------------------------------------------------------
async function pureChecks() {
  console.log("\n-- contact validation (pure) --");
  const all = parseContact({
    email: "someone@example.com",
    phone: "+00 314 159 2653",
    websiteUrl: "https://site.example.com",
    repoUrl: "https://repo.example.com/x",
    legalUrl: "https://site.example.com/legal",
  });
  check("all valid values are kept", all.email === "someone@example.com" && all.hasPhone && !!all.websiteUrl && !!all.repoUrl && !!all.legalUrl);
  check("the parsed contact never carries the phone number itself", !JSON.stringify(all).includes("314"));
  const none = parseContact({});
  check("missing values -> nothing rendered", !none.email && !none.hasPhone && !none.websiteUrl && !none.repoUrl && !none.legalUrl);
  const bad = parseContact({
    email: "not-an-email",
    phone: "call me",
    websiteUrl: "http://insecure.example.com",
    repoUrl: "javascript:alert(1)",
    legalUrl: "ftp://x.example.com",
  });
  check("invalid values -> nothing rendered (no placeholder)", !bad.email && !bad.hasPhone && !bad.websiteUrl && !bad.repoUrl && !bad.legalUrl);
  check("phone rule: too short / too long / letters refused", ![("12345"), "+1234567890123456789012", "+212 6abc"].some((p) => parseContact({ phone: p }).hasPhone));
  check("phone rule: +, digits, spaces, (), - accepted", parseContact({ phone: "+212 (6) 00-11-22" }).hasPhone);
  check("URL with credentials refused", !parseContact({ websiteUrl: "https://u:p@example.com" }).websiteUrl);
  check("values are trimmed", parseContact({ email: "  a@example.com " }).email === "a@example.com");
  check("the contact name is no longer part of the contact model", !("name" in all));
  check("WhatsApp only when the flag is exactly \"true\"", isWhatsappEnabled("true") && !isWhatsappEnabled("TRUE") && !isWhatsappEnabled("1") && !isWhatsappEnabled(undefined) && !isWhatsappEnabled(" true"));
  check("tel: link uses + and digits only", telHref("+212 6 00 11-22") === "tel:+21260011" + "22" && telHref("06 00 11 22") === "tel:06001122");
  check("wa.me link uses digits only and an encoded message", whatsappHref("+212 6 00 11 22", "Hello JC PROD, a b") === "https://wa.me/212600112" + "2?text=Hello%20JC%20PROD%2C%20a%20b");

  // Contact form message (lib/contact-message.ts; two fields since Dec 13): who and message, the default, per language.
  for (const l of LOCALES) {
    const all = JSON.parse(readFileSync(`messages/${l}.json`, "utf8"));
    const t = createTranslator({ locale: l, messages: all, namespace: "Landing" });
    const L = all.Landing as Record<string, string>;
    const hello = `${L.composeHello.replace("{org}", ORG_NAME)}\n\n`;
    const make = (who: string, message = "") => composeContactMessage(t, ORG_NAME, { who, message });
    const both = make("  Salma,  Café Zitoun ", "12 tables.");
    const whoOnly = make("Salma, Café Zitoun");
    const msgOnly = make("", "12 tables.");
    const none = make(" ", " ");
    const clean = (x: string) => !/[{}]/.test(x) && !x.includes("  ") && !x.includes("undefined");
    check(`compose (${l}): who + message -> greeting, the name and café, the message, no default`, both.startsWith(hello) && both.includes("Salma, Café Zitoun") && both.endsWith("12 tables.") && !both.includes(L.composeDefault) && clean(both), both);
    check(`compose (${l}): who only -> the name and café, the default sentence`, whoOnly.startsWith(hello) && whoOnly.includes("Salma, Café Zitoun") && whoOnly.endsWith(L.composeDefault) && clean(whoOnly), whoOnly);
    check(`compose (${l}): message only -> no intro, exactly the greeting and the message`, msgOnly === hello + "12 tables.", msgOnly);
    check(`compose (${l}): all empty -> exactly the greeting and the default sentence`, none === hello + L.composeDefault, none);
  }
  const mail = mailtoHref("a@example.com", "Kadence: subscription", "Hello,\n\nThanks.");
  check("mailto: subject and body are URL-encoded", mail === "mailto:a@example.com?subject=Kadence%3A%20subscription&body=Hello%2C%0A%0AThanks.");

  console.log("\n-- client IP and key (pure) --");
  check("IPv4 kept", normalizeIp("203.0.113.7") === "203.0.113.7");
  check("IPv4-mapped IPv6 -> IPv4", normalizeIp("::ffff:203.0.113.7") === "203.0.113.7");
  check("IPv6 collapsed to /64", normalizeIp("2001:db8:1:2:aaaa::1") === "2001:db8:1:2::/64" && normalizeIp("2001:DB8:1:2:ffff:1:2:3") === "2001:db8:1:2::/64");
  check("garbage -> null", normalizeIp("not-an-ip") === null && normalizeIp("999.1.1.1") === null);
  const h = (v?: string) => new Headers(v === undefined ? {} : { "x-forwarded-for": v });
  check("single x-forwarded-for entry is used", clientIpFrom(h("203.0.113.9")) === "203.0.113.9");
  check("a chain of addresses -> no trustworthy IP", clientIpFrom(h("203.0.113.9, 10.0.0.1")) === null);
  check("missing header -> no trustworthy IP", clientIpFrom(h()) === null);
  const k1 = hashClientIp("203.0.113.9");
  check("client key is 32 hex characters", /^[0-9a-f]{32}$/.test(k1));
  check("client key is deterministic and differs per IP", k1 === hashClientIp("203.0.113.9") && k1 !== hashClientIp("203.0.113.10"));
  check("client key does not contain the IP", !k1.includes("203.0.113.9"));
  check("no trustworthy IP -> shared 'unknown' bucket with limit 10", demoLoginKeys(h("1.1.1.1, 2.2.2.2"), "x").client === "x:unknown" && demoLoginKeys(h(), "x").clientLimit.limit === 10);
  check("limits: 5/60 s per client, 30/60 s global", DEMO_LOGIN_LIMITS.client.limit === 5 && DEMO_LOGIN_LIMITS.client.windowSeconds === 60 && DEMO_LOGIN_LIMITS.global.limit === 30 && DEMO_LOGIN_LIMITS.global.windowSeconds === 60);

  console.log("\n-- source rules --");
  const throttleSrc = readFileSync("lib/throttle.ts", "utf8").replace(/\/\/.*$/gm, "");
  check("throttle window uses the database clock only (no Date in lib/throttle.ts)", !/new Date|Date\.now/.test(throttleSrc) && /now\(\)/.test(throttleSrc));
  const routeSrc = readFileSync("app/api/demo-login/route.ts", "utf8").replace(/\/\/.*$/gm, "");
  check("demo-login passes only the user-agent header to Better Auth", /headers: new Headers\(userAgent \? \{ "user-agent"/.test(routeSrc) && !/headers:\s*request\.headers/.test(routeSrc));
  check("demo-login never reads an email from the form", !/get\(["']email["']\)/.test(routeSrc));
  check("demo-login logs only name and code", /console\.error\("demo-login failed", \{ name: e\?\.name, code: e\?\.code \}\)/.test(routeSrc) && (routeSrc.match(/console\./g) ?? []).length === 1);
}

// ---------------------------------------------------------------------------------------------
async function throttleChecks() {
  console.log("\n-- throttle core (database, throwaway keys) --");
  const k = `${PREFIX}:short`;
  const first = [];
  for (let i = 0; i < 4; i++) first.push(await takeToken(k, 3, 2));
  check("short window: 3 allowed, then denied", first.join() === "true,true,true,false", first.join());
  await sleep(2300);
  check("after the window the key is allowed again", await takeToken(k, 3, 2));

  const kc = `${PREFIX}:concurrent`;
  const results = await Promise.all(Array.from({ length: 20 }, () => takeToken(kc, 7, 60)));
  check("20 simultaneous requests on one key allow exactly the limit (7)", results.filter(Boolean).length === 7, `${results.filter(Boolean).length} allowed`);
  for (let i = 0; i < 10; i++) await takeToken(kc, 7, 60);
  const capped = await prisma.throttleBucket.findUnique({ where: { key: kc } });
  check("count stops at limit + 1 while denied", capped?.count === 8, `count ${capped?.count}`);

  const ka = `${PREFIX}:a`;
  const kb = `${PREFIX}:b`;
  await takeToken(ka, 1, 60);
  check("different keys are independent", !(await takeToken(ka, 1, 60)) && (await takeToken(kb, 1, 60)));

  // Demo login gate: per client, then global (client checked first).
  const ipHeaders = (ip: string) => new Headers({ "x-forwarded-for": ip });
  const one = [];
  for (let i = 0; i < 6; i++) one.push(await demoLoginAllowed(ipHeaders("198.51.100.1"), PREFIX));
  check("gate: 5 sign-ins per client, the 6th denied", one.join() === "true,true,true,true,true,false", one.join());
  const globalAfterClient = await prisma.throttleBucket.findUnique({ where: { key: `${PREFIX}:global` } });
  check("a client-throttled request does not use the global budget", globalAfterClient?.count === 5, `global ${globalAfterClient?.count}`);
  const many = [];
  for (let i = 2; i <= 27; i++) many.push(await demoLoginAllowed(ipHeaders(`198.51.100.${i}`), PREFIX));
  check("gate: global cap of 30 (25 more from other clients allowed)", many.slice(0, 25).every(Boolean), many.join());
  check("gate: the 31st sign-in from a new client is denied by the global cap", many[25] === false);

  const unknown = [];
  for (let i = 0; i < 11; i++) unknown.push(await takeToken(`${PREFIX}:unknown-probe`, DEMO_LOGIN_LIMITS.unknown.limit, 60));
  check("unknown bucket: 10 allowed, the 11th denied", unknown.filter(Boolean).length === 10 && unknown[10] === false);

  const rows = await prisma.throttleBucket.findMany({ where: { key: { startsWith: PREFIX } } });
  const ipKeys = rows.filter((r) => r.key.startsWith(`${PREFIX}:ip:`));
  check("client keys are stored as 32-hex hashes", ipKeys.length === 27 && ipKeys.every((r) => /^[0-9a-f]{32}$/.test(r.key.slice(`${PREFIX}:ip:`.length))), `${ipKeys.length} keys`);
  check("no stored key contains a raw test IP", rows.every((r) => !r.key.includes("198.51.100")));

  // Cleanup only removes buckets whose window started more than a day ago.
  await prisma.$executeRaw`INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${`${PREFIX}:old`}, 1, now() - interval '2 days'), (${`${PREFIX}:recent`}, 1, now() - interval '23 hours')`;
  await cleanupThrottleBuckets();
  const old = await prisma.throttleBucket.findUnique({ where: { key: `${PREFIX}:old` } });
  const recent = await prisma.throttleBucket.findUnique({ where: { key: `${PREFIX}:recent` } });
  const fresh = await prisma.throttleBucket.findUnique({ where: { key: kc } });
  check("cleanup deletes a 2-day-old bucket", old === null);
  check("cleanup keeps a 23-hour-old bucket and current buckets", recent !== null && fresh !== null);

  let rejected = false;
  try {
    await prisma.$executeRaw`INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${`${PREFIX}:neg`}, -1, now())`;
  } catch {
    rejected = true;
  }
  check("database CHECK refuses a negative count", rejected);
}

// ---------------------------------------------------------------------------------------------
type Res = { status: number; location: string; cookies: string[]; body: string };

async function http(path: string, init: RequestInit = {}): Promise<Res> {
  const res = await fetch(BASE + path, { redirect: "manual", ...init });
  return { status: res.status, location: res.headers.get("location") ?? "", cookies: res.headers.getSetCookie(), body: await res.text() };
}

function demoPost(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return http("/api/demo-login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "kadence-test-landing", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

const sessionCookie = (cookies: string[]) => cookies.map((c) => c.split(";")[0]).find((c) => /session_token=/.test(c));
function tokenOf(cookies: string[]): string | null {
  const c = sessionCookie(cookies);
  if (!c) return null;
  const value = decodeURIComponent(c.slice(c.indexOf("=") + 1));
  return value.split(".")[0] || null;
}
const cookieHeader = (cookies: string[]) => cookies.map((c) => c.split(";")[0]).join("; ");
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";
const redirectsToSignIn = (body: string) => /__next-page-redirect[^>]*sign-in|NEXT_REDIRECT;[^"]*sign-in/.test(body);

async function sessionOf(cookies: string[]) {
  const token = tokenOf(cookies);
  if (!token) return null;
  createdSessionTokens.push(token);
  return prisma.session.findUnique({ where: { token }, include: { user: { select: { email: true } } } });
}

async function landingChecks() {
  console.log("\n-- landing page over HTTP --");
  const expectContact = parseContact({
    email: process.env.NEXT_PUBLIC_CONTACT_EMAIL,
    phone: process.env.NEXT_PUBLIC_CONTACT_PHONE,
    websiteUrl: process.env.NEXT_PUBLIC_PORTFOLIO_URL,
    repoUrl: process.env.NEXT_PUBLIC_REPO_URL,
    legalUrl: process.env.NEXT_PUBLIC_LEGAL_URL,
  });
  const whatsappOn = expectContact.hasPhone && isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP);
  const valid = [expectContact.email, expectContact.hasPhone, expectContact.websiteUrl, expectContact.repoUrl, expectContact.legalUrl].filter(Boolean).length;
  console.log(`(contact: ${valid} of 5 items valid in this process, WhatsApp ${whatsappOn ? "on" : "off"}; they must match the build)`);
  const demoUrl = tableUrl(getAppUrl().url, DEMO_CONFIG.slug, DEMO_CONFIG.table1Code);
  const secrets = ["DEMO_PASSWORD", "CRON_SECRET", "BETTER_AUTH_SECRET"].map((n) => process.env[n]).filter((v): v is string => !!v && v.length >= 8);
  const emails = Object.values(DEMO_CONFIG.emails);
  const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, "utf8")).Landing as Record<string, string> & { heroTicket: Record<string, string> }]));
  const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  // Configured contact values are the owner's, not our copy: removed before the "portfolio" scan.
  const configured = [expectContact.websiteUrl, expectContact.repoUrl, expectContact.legalUrl, expectContact.email].filter((v): v is string => !!v);

  for (const l of LOCALES) {
    const r = await http(`/${l}`);
    const html = r.body;
    const m = messages[l];
    check(`/${l}: 200`, r.status === 200, `status ${r.status}`);
    const htmlTag = /<html[^>]*>/i.exec(html)?.[0] ?? "";
    check(`/${l}: <html lang="${l}" dir="${l === "ar" ? "rtl" : "ltr"}">`, htmlTag.includes(`lang="${l}"`) && htmlTag.includes(`dir="${l === "ar" ? "rtl" : "ltr"}"`));
    check(`/${l}: no data-theme in the server HTML <html> tag`, !htmlTag.includes("data-theme"));
    check(`/${l}: exactly one h1`, (html.match(/<h1[\s>]/g) ?? []).length === 1);
    const forms = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)].filter((f) => /action="\/api\/demo-login"/.test(f[0]));
    const okForms = forms.filter((f) => /method="post"/i.test(f[0]) && /<button[^>]*type="submit"/.test(f[1]) && new RegExp(`name="locale" value="${l}"`).test(f[1]));
    const roles = forms.map((f) => /name="role" value="([a-z]+)"/.exec(f[1])?.[1]).sort().join();
    check(`/${l}: three POST forms to /api/demo-login, each with a submit button and the locale`, forms.length === 3 && okForms.length === 3, `${forms.length} forms, ${okForms.length} complete`);
    check(`/${l}: the forms carry roles kitchen, owner, waiter`, roles === "kitchen,owner,waiter", roles);
    check(`/${l}: role buttons use this locale's wording`, [m.roleOwnerButton, m.roleKitchenButton, m.roleWaiterButton].every((b) => decode(html).includes(`>${b}<`)));
    check(`/${l}: QR <svg role="img"> with an accessible name, black on white`, /<svg[^>]*role="img"[^>]*aria-label="[^"]{10,}"/.test(html) && html.includes('fill="#fff"') && html.includes('fill="#000"'));
    // T6 (owner OK, Dec 11): the QR sits in the desktop-only block (.l-qr, display:none under 1024 px); the customer
    // link is there at every width.
    check(`/${l}: QR inside the desktop-only block, with its caption`, /<div class="l-qr">[\s\S]*?role="img"[\s\S]*?<\/svg>[\s\S]*?<p>[^<]{20,}<\/p>/.test(html));
    check(`/${l}: the customer link reads "${m.customerOpen}"`, decode(html).includes(`href="${demoUrl}">${m.customerOpen}<`));
    check(`/${l}: "Open as a customer" links to the demo table URL; the URL is not printed as text`, html.includes(`href="${demoUrl}"`) && !html.includes(`>${demoUrl}<`));
    check(`/${l}: skip link to #main and a main landmark`, /href="#main"/.test(html) && /<main[^>]*id="main"/.test(html));
    check(`/${l}: header, main, footer landmarks`, /<header[\s>]/.test(html) && /<main[\s>]/.test(html) && /<footer[\s>]/.test(html));
    check(`/${l}: no secret values in the HTML`, secrets.every((s) => !html.includes(s)));
    check(`/${l}: no demo account emails in the HTML`, emails.every((e) => !html.includes(e)));
    check(`/${l}: hreflang alternates for en, fr, ar`, LOCALES.every((x) => new RegExp(`<link[^>]*rel="alternate"[^>]*hrefLang="${x}"`, "i").test(html)));
    check(`/${l}: not marked noindex`, !/noindex/i.test(html));

    // ---- Framing (step 17c) ----
    let scrubbed = html;
    for (const v of configured) scrubbed = scrubbed.split(v).join("");
    check(`/${l}: no "portfolio" anywhere in the HTML (metadata, copy, message keys)`, !/portfolio/i.test(scrubbed) && !/personal project/i.test(scrubbed));
    const title = decode(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "");
    const description = decode(/<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "");
    check(`/${l}: <title> names ${ORG_NAME}, under 60 characters`, title.includes(ORG_NAME) && title.length < 60, `${title.length} chars`);
    check(`/${l}: meta description under 160 characters`, description.length > 0 && description.length < 160, `${description.length} chars`);
    check(`/${l}: openGraph title and description`, /<meta property="og:title" content="[^"]+"/.test(html) && /<meta property="og:description" content="[^"]+"/.test(html));
    // T1 (owner OK, Dec 11): the beta badge replaces the under-construction line; no "under construction" left.
    const beta = { en: "Free during the beta", fr: "Gratuit pendant la bêta", ar: "مجاني خلال المرحلة التجريبية" }[l];
    check(`/${l}: the exact beta badge is rendered`, m.beta === beta && decode(html).includes(`>${beta}<`));
    check(`/${l}: no "under construction" line left`, !/under construction|en construction|قيد الإنشاء/i.test(decode(html)));
    // T2 (owner OK, Dec 11): "Talk to us" -> #contact replaces "Subscribe" -> #subscribe.
    check(`/${l}: "Try the live demo" -> #demo and "Talk to us" -> #contact`, new RegExp(`href="#demo"[^>]*>${m.tryDemo}`).test(decode(html)) && new RegExp(`href="#contact"[^>]*>${m.talkToUs}<`).test(decode(html)));
    check(`/${l}: no #subscribe link or section left`, !html.includes('href="#subscribe"') && !html.includes('id="subscribe"'));
    // T3 (owner OK, Dec 11): #contact replaces #subscribe. Slice 4: its only form is the contact form, which posts
    // nothing: no action, no method, Send disabled in the server HTML (enabled by its script, which opens WhatsApp or
    // the e-mail app), two labelled optional fields (Dec 13), the café example only in the message, no phone or e-mail field.
    const subscribe = /<section[^>]*id="contact"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    check(`/${l}: #contact exists`, subscribe.length > 0);
    const cform = /<form class="l-cform"[^>]*>[\s\S]*?<\/form>/.exec(subscribe)?.[0] ?? "";
    const formExpected = whatsappOn || !!expectContact.email;
    check(`/${l}: #contact has the contact form ${formExpected ? "" : "NOT "}(WhatsApp or e-mail ${formExpected ? "set" : "unset"})`, !!cform === formExpected);
    check(`/${l}: #contact has no other form`, (subscribe.match(/<form\b/g) ?? []).length === (formExpected ? 1 : 0));
    if (cform) {
      const tag = /<form\b[^>]*>/.exec(cform)![0];
      check(`/${l}: contact form has no action and no method (nothing posts to our server)`, !/\b(action|method)=/.test(tag));
      check(`/${l}: contact form Send is a submit button, disabled in the server HTML`, /<button type="submit"[^>]*disabled=""/.test(cform));
      const fields = [...cform.matchAll(/<(input|textarea)\b[^>]*>/g)].map((f) => f[0]);
      const labelled = fields.every((f) => { const fid = /id="([^"]+)"/.exec(f)?.[1]; return !!fid && cform.includes(`for="${fid}"`); });
      check(`/${l}: contact form: "name and café" and message, each with a visible label; only the message is required`, fields.length === 2 && ["who", "message"].every((n, i) => fields[i].includes(`name="${n}"`)) && labelled && fields[0].indexOf("required") < 0 && /\brequired\b/.test(fields[1]) && fields[1].includes('aria-required="true"'));
      check(`/${l}: contact form: each field has its example placeholder (name, café example)`, decode(fields[0]).includes(`placeholder="${m.formWhoExample}"`) && decode(fields[1]).includes(`placeholder="${m.formMessageExample}"`));
      check(`/${l}: contact form: the line above the fields (WhatsApp icon) says nothing is sent until Send in WhatsApp`, decode(cform).includes(`>${m.formIntroWhatsapp}<`) && /class="l-cform-intro"[^>]*><svg/.test(cform) && /class="l-btn l-btn-wa"[^>]*>(<!-- -->)?<svg/.test(cform));
      check(`/${l}: contact form asks for no phone and no e-mail`, !/type="(tel|email)"/.test(cform));
      check(`/${l}: contact form labels in this language, with the "optional" line`, [m.formWho, m.formMessage, m.formOptional].every((x) => decode(cform).includes(`>${x}<`)));
    }
    // T4 (owner OK, Dec 11): nothing on the page posts to our server except the three demo sign-in forms.
    const allForms = [...html.matchAll(/<form\b[^>]*>/g)].map((f) => f[0]);
    const postForms = allForms.filter((f) => /method="post"/i.test(f));
    check(`/${l}: exactly 3 POST forms on the page, all to /api/demo-login; any other form is the contact form`, postForms.length === 3 && postForms.every((f) => /action="\/api\/demo-login"/.test(f)) && allForms.filter((f) => !postForms.includes(f)).every((f) => f.startsWith('<form class="l-cform"') && !/\b(action|method)=/.test(f)) && allForms.length - postForms.length <= 1, `${allForms.length} forms`);
    // T5 (owner OK, Dec 11): no price and no date anywhere in the visible text of the page.
    const visible = decode(html.replace(/<head\b[\s\S]*?<\/head>/, " ").replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " "));
    check(`/${l}: no price and no date anywhere on the page`, !/\d+([.,]\d+)?\s*(MAD|DH|dhs?|€|\$|EUR|USD|درهم)|\/\s*(month|mois)|\b20\d\d\b|\b\d{1,2}\/\d{1,2}\b/i.test(visible));
    // T8 (owner OK, Dec 11): the dropped sections are gone, messages included.
    check(`/${l}: no "How it works", feature list or "Security / Built with" left`, !["howTitle", "featuresTitle", "securityTitle", "builtWithTitle", "aboutText"].some((k) => k in m) && !html.includes('id="how-title"') && !html.includes('id="features-title"') && !html.includes('id="security-title"'));
    // Every "Kadence" in the visible text is burgundy (<span class="kad">), except the logo wordmark.
    const textKadence = (visible.match(/Kadence/g) ?? []).length;
    const kadSpans = (html.match(/<span class="kad">Kadence<\/span>/g) ?? []).length;
    const wordmark = (html.match(/<span class="l-brand-word"[^>]*>Kadence<\/span>/g) ?? []).length;
    check(`/${l}: every "Kadence" in the text is a .kad span, the logo wordmark is not`, wordmark === 1 && kadSpans >= 3 && textKadence === kadSpans + wordmark, `${textKadence} in text, ${kadSpans} .kad, ${wordmark} wordmark`);
    // Roles: one real screenshot per role, light and dark, named.
    // (Outside the hero: since Dec 13 the hero's floating devices use the same light/dark classes, checked below.)
    const roleCopy = (m as unknown as { roles: { alt: string }[] }).roles;
    const noHero = html.replace(/<section id="hero"[\s\S]*?<\/section>/, "");
    check(`/${l}: three role screenshots, each in light and dark with its alt text`, roleCopy.every((r) => (decode(noHero).match(new RegExp(`alt="${r.alt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "g")) ?? []).length === 2) && (noHero.match(/class="l-only-light"/g) ?? []).length === 3 && (noHero.match(/class="l-only-dark"/g) ?? []).length === 3);
    check(`/${l}: role screenshots for this locale (${l === "ar" ? "Arabic" : "English"} captures), lazy`, [...html.matchAll(/<img[^>]*class="l-only-(?:light|dark)"[^>]*>/g)].every((x) => /loading="lazy"/.test(x[0]) && (l === "ar" ? /-ar__/.test(x[0]) : !/-ar__/.test(x[0]))));

    // ---- Header (Tempo since Dec 13) and hero (landing slice 2, Dec 11) ----
    const header = /<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";
    check(`/${l}: header: staff sign-in links to /${l}/sign-in with its full label`, new RegExp(`<a class="l-staff" href="/${l}/sign-in">[\\s\\S]*?>${m.staffSignIn}<`).test(decode(header)));
    const langLinks = [...header.matchAll(/<a href="\/(fr|ar|en)" lang="(fr|ar|en)" hrefLang="(fr|ar|en)"/g)].map((x) => x[1] + x[2] + x[3]);
    check(`/${l}: language menu: one link per locale with lang and hreflang`, langLinks.sort().join() === "ararar,enenen,frfrfr", langLinks.join());
    check(`/${l}: language menu: native names, no flags`, ["Français", "العربية", "English"].every((n) => decode(header).includes(`>${n}<`)) && !/flag|[\u{1F1E6}-\u{1F1FF}]/iu.test(header));
    const menu = /<nav class="l-menu-pop[\s\S]*?<\/nav>/.exec(header)?.[0] ?? "";
    const menuLinks = [...menu.matchAll(/href="([^"]+)"/g)].map((x) => x[1]).join();
    check(`/${l}: phone menu in the server HTML: the four sections in order, a separator, staff sign-in, the theme switch`, menuLinks === `#roles,#demo,#start,#contact,/${l}/sign-in` && /href="#contact"[\s\S]*<hr[\s\S]*sign-in[\s\S]*role="switch"/.test(menu), menuLinks);
    check(`/${l}: every section the menu names exists`, ["roles", "demo", "start", "contact"].every((id) => new RegExp(`<section id="${id}"`).test(html)));
    check(`/${l}: language button names the current language`, decode(header).includes(`aria-label="${m.languageMenu.replace("{name}", { en: "English", fr: "Français", ar: "العربية" }[l])}"`));
    check(`/${l}: header clock: Casablanca, filled in the browser (empty <time> in the server HTML)`, decode(header).includes(`>${m.city}<`) && /<time class="l-mono[^"]*"><\/time>/.test(header));
    const hero = /<section id="hero"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    check(`/${l}: hero: the h1 is the new headline, with the lead`, decode(hero).includes(`>${m.heroTitle}</h1>`) && decode(hero).includes(`>${m.heroLead}<`));
    check(`/${l}: hero photo is the high-priority image, decorative`, /<img[^>]*alt=""[^>]*fetchPriority="high"|<img[^>]*fetchPriority="high"[^>]*alt=""/i.test(hero));
    check(`/${l}: hero: one ticket (role img, named) with its labelled pause/play pill (aria-pressed)`, (hero.match(/class="l-ticket /g) ?? []).length === 1 && /class="l-ticket[^"]*" role="img" aria-label="[^"]{10,}"/.test(hero) && /<button type="button" class="l-pause l-glass l-glass-photo" aria-pressed="(true|false)">/.test(hero) && (decode(hero).includes(`${m.heroTicket.pause}</button>`) || decode(hero).includes(`${m.heroTicket.play}</button>`)));
    check(`/${l}: header is Tempo: brand, the Casablanca clock in the centre (with its beat), then the actions`, /class="l-h-left"[\s\S]*class="l-h-mid"[\s\S]*class="l-beat"[\s\S]*class="l-clock"[\s\S]*class="l-h-right"/.test(header) && !/l-grow/.test(header) && (header.match(/<time\b/g) ?? []).length === 1);
    // Floating devices restored (owner, Dec 13, as the mockup): a tablet (kitchen board) and a phone (customer menu),
    // decorative, each with its light and dark screenshot in this language; still in the server HTML (no data-motion).
    const devices = [...hero.matchAll(/<div class="l-device (l-device-tablet|l-device-phone)[^"]*" aria-hidden="true">([\s\S]*?)<\/div>/g)];
    const shotName = l === "ar" ? ["board-spread-kitchen-ar__hero", "customer-menu-ar__hero"] : ["board-spread-kitchen__hero", "customer-menu__hero"];
    check(`/${l}: hero: a tablet with the kitchen board and a phone with the customer menu, decorative, light + dark, in this language`,
      devices.length === 2 && devices.every((d, i) => (d[2].match(/<img\b[^>]*alt=""/g) ?? []).length === 2 && d[2].includes(shotName[i])), devices.map((d) => d[1]).join());
    check(`/${l}: hero: the photo plus the 4 device screenshots, all decorative`, (hero.match(/<img\b/g) ?? []).length === 5 && (hero.match(/<img\b[^>]*alt=""/g) ?? []).length === 5);
    check(`/${l}: hero: the scene is still in the server HTML (no data-motion)`, /class="l-scene"/.test(hero) && !/data-motion=/.test(hero));
    check(`/${l}: refraction only on the badge and the ticket`, (html.match(/class="[^"]*\bl-refract\b/g) ?? []).length === 2 && html.includes('id="l-refract"'));
    check(`/${l}: glass starts solid on the server (data-glass="off"), header over the hero (data-scrolled="0")`, /id="landing"[^>]*data-glass="off"[^>]*data-scrolled="0"/.test(html));
    const footer = /<footer[\s\S]*?<\/footer>/.exec(html)?.[0] ?? "";
    check(`/${l}: footer "© ${ORG_NAME}" with no year`, footer.includes(`© ${ORG_NAME}`) && !/\b(19|20)\d\d\b/.test(footer.replace(/<[^>]+>/g, " ")));
    // T7 (owner OK, Dec 11): the footer byline replaces the About text; still only the organization is named.
    const byline = m.byline.replace("<kad>Kadence</kad>", '<span class="kad">Kadence</span>').replace("{org}", ORG_NAME);
    check(`/${l}: footer byline "${m.byline.replace(/<\/?kad>/g, "").replace("{org}", ORG_NAME)}", naming only ${ORG_NAME}`, decode(footer).includes(byline));
    check(`/${l}: footer staff sign-in goes to /${l}/sign-in`, footer.includes(`href="/${l}/sign-in"`));

    // ---- Contact: each item rendered if and only if its variable is set and valid ----
    const plain = decode(html);
    const rendered = {
      email: /href="mailto:/.test(html),
      // The phone item is the contact form's "Send on WhatsApp" when NEXT_PUBLIC_CONTACT_WHATSAPP is "true", else
      // "Show phone number".
      phone: new RegExp(`>\\s*${m.showPhone}\\s*<`).test(plain) || new RegExp(`</svg>${m.formSendWhatsapp}</button>`).test(plain),
      website: new RegExp(`>\\s*${m.contactWebsite}\\s*</a>`).test(plain),
      repo: new RegExp(`>\\s*${m.contactRepo}\\s*</a>`).test(plain),
      legal: new RegExp(`>\\s*${m.legalLink}\\s*</a>`).test(plain),
    };
    const expected = {
      email: !!expectContact.email,
      phone: expectContact.hasPhone,
      website: !!expectContact.websiteUrl,
      repo: !!expectContact.repoUrl,
      legal: !!expectContact.legalUrl,
    };
    for (const item of Object.keys(expected) as (keyof typeof expected)[]) {
      check(`/${l}: contact ${item} ${expected[item] ? "rendered" : "NOT rendered"} (variable ${expected[item] ? "valid" : "unset or invalid"})`, rendered[item] === expected[item]);
    }
    if (expectContact.email) {
      const href = /href="(mailto:[^"]*)"/.exec(html)?.[1] ?? "";
      const decodedHref = decode(href);
      check(`/${l}: email is a mailto to the configured address with an encoded subject and body`,
        decodedHref.startsWith(`mailto:${expectContact.email}?subject=`) && decodedHref.includes(encodeURIComponent(m.mailSubject)) && decodedHref.includes("&body=") && !/\s/.test(decodedHref));
      const body = decodeURIComponent(decodedHref.split("&body=")[1] ?? "");
      check(`/${l}: with the fields empty, the e-mail body is the default message`, body === `${m.composeHello.replace("{org}", ORG_NAME)}\n\n${m.composeDefault}`, body);
    }
    if (expectContact.websiteUrl) check(`/${l}: website link points at the configured URL`, html.includes(`href="${expectContact.websiteUrl}"`));
    if (expectContact.repoUrl) check(`/${l}: repo link points at the configured URL`, html.includes(`href="${expectContact.repoUrl}"`));
    if (expectContact.legalUrl) check(`/${l}: legal link points at the configured URL`, html.includes(`href="${expectContact.legalUrl}"`));
    check(`/${l}: footer and demo section link to the privacy page`, (html.match(new RegExp(`href="/${l}/privacy"`, "g")) ?? []).length === 2 && footer.includes(`href="/${l}/privacy"`));
    check(`/${l}: no tel: and no wa.me link in the server-rendered HTML`, !html.includes("tel:") && !html.includes("wa.me"));
    const phone = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim();
    if (phone) {
      const digits = phone.replace(/\D/g, "");
      check(`/${l}: the phone number (as typed or as digits) is NOT in the server-rendered HTML`, !html.includes(phone) && !html.includes(digits));
    }
  }

  // The reveal really has the number (and WhatsApp when enabled): in a JavaScript file, not the HTML.
  if (expectContact.hasPhone) {
    const phone = process.env.NEXT_PUBLIC_CONTACT_PHONE!.trim();
    const html = (await http("/en")).body;
    const scripts = [...new Set([...html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g)].map((s) => s[1]))];
    let inJs = false;
    let waJs = false;
    for (const s of scripts) {
      const js = (await http(s)).body;
      if (js.includes(phone)) {
        inJs = true;
        if (js.includes("wa.me")) waJs = true;
      }
    }
    check("the phone number is in a client JavaScript file (revealed on click)", inJs, `${scripts.length} scripts searched`);
    if (whatsappOn) check("the WhatsApp link builder is in the same JavaScript file (shown on click)", waJs);
  }
}

async function demoLoginChecks() {
  console.log("\n-- /api/demo-login over HTTP --");
  const origin = BASE!;
  {
    const r = await http("/api/demo-login");
    check("GET -> 405", r.status === 405, `status ${r.status}`);
  }
  {
    const r = await demoPost({ role: "owner", locale: "en" });
    check("POST without Origin -> 403, no cookie", r.status === 403 && r.cookies.length === 0, `status ${r.status}`);
    const foreign = await demoPost({ role: "owner", locale: "en" }, { origin: "https://evil.example" });
    check("POST with a foreign Origin -> 403, no cookie", foreign.status === 403 && foreign.cookies.length === 0, `status ${foreign.status}`);
    const nul = await demoPost({ role: "owner", locale: "en" }, { origin: "null" });
    check('POST with Origin "null" -> 403', nul.status === 403, `status ${nul.status}`);
    const cross = await demoPost({ role: "owner", locale: "en" }, { origin, "sec-fetch-site": "cross-site" });
    check("POST with Sec-Fetch-Site: cross-site -> 403", cross.status === 403, `status ${cross.status}`);
  }

  const demo = await prisma.restaurant.findUnique({ where: { slug: DEMO_CONFIG.slug }, select: { id: true, isDemo: true, name: true } });
  if (!demo?.isDemo) {
    check("demo restaurant is seeded (npm run demo:seed)", false);
    return;
  }

  // Fresh throttle state for the IPs this run uses (dev only), including the global bucket.
  const ips = { owner: "203.0.113.11", kitchen: "203.0.113.12", waiter: "203.0.113.13", extra: "203.0.113.14", locale: "203.0.113.15", flood: "203.0.113.16", bad: "203.0.113.17" };
  for (const ip of Object.values(ips)) httpBucketKeys.add(`demo-login:ip:${hashClientIp(ip)}`);
  httpBucketKeys.add("demo-login:global");
  await prisma.throttleBucket.deleteMany({ where: { key: { in: [...httpBucketKeys] } } });
  const xff = (ip: string) => ({ origin, "x-forwarded-for": ip });

  if (UNAVAILABLE_MODE) {
    console.log("(server started with a DEMO_PASSWORD override: expecting demo=unavailable)");
    const before = await prisma.session.count({ where: { user: { email: { in: Object.values(DEMO_CONFIG.emails) } } } });
    for (const [role, l] of [["owner", "en"], ["kitchen", "fr"], ["waiter", "ar"]] as const) {
      const r = await demoPost({ role, locale: l }, xff(ips[role]));
      check(`${role}: 303 to /${l}?demo=unavailable#demo, no cookie, empty body`, r.status === 303 && r.location === `/${l}?demo=unavailable#demo` && r.cookies.length === 0 && r.body === "", `status ${r.status}, location ${r.location}`);
    }
    const after = await prisma.session.count({ where: { user: { email: { in: Object.values(DEMO_CONFIG.emails) } } } });
    check("no demo session was created", after === before, `${before} -> ${after}`);
    const page = await http("/en?demo=unavailable");
    check("the landing page still answers 200 with ?demo=unavailable", page.status === 200);
    return;
  }

  const expectedUa = "kadence-test-landing";
  const signedIn: Record<string, string[]> = {};
  for (const [role, l, target] of [
    ["owner", "en", "/en/kitchen/demo/stats"],
    ["kitchen", "fr", "/fr/kitchen/demo"],
    ["waiter", "ar", "/ar/kitchen/demo"],
  ] as const) {
    const r = await demoPost({ role, locale: l }, xff(ips[role]));
    check(`${role}: 303 with Set-Cookie to ${target}`, r.status === 303 && r.location === target && !!sessionCookie(r.cookies), `status ${r.status}, location ${r.location}`);
    signedIn[role] = r.cookies;
    const s = await sessionOf(r.cookies);
    check(`${role}: the session belongs to ${DEMO_CONFIG.emails[role]}`, s?.user.email === DEMO_CONFIG.emails[role]);
    check(`${role}: the session row stores no IP (ipAddress null or empty)`, !!s && (s.ipAddress === null || s.ipAddress === ""), `ipAddress length ${s?.ipAddress?.length}`);
    check(`${role}: the session keeps the user-agent`, s?.userAgent === expectedUa);
  }

  const get = (path: string, cookies: string[]) => http(path, { headers: { cookie: cookieHeader(cookies) } });
  const isPage = (r: Res) => r.status === 200 && r.body.includes(demo.name) && !r.body.includes(NOT_FOUND) && !redirectsToSignIn(r.body);
  const pendingCount = await prisma.order.count({ where: { restaurantId: demo.id, status: "PENDING" } });

  {
    const board = await get("/en/kitchen/demo", signedIn.owner);
    const stats = await get("/en/kitchen/demo/stats", signedIn.owner);
    check("owner: kitchen board 200 with the restaurant", isPage(board));
    check("owner: stats page 200 with the restaurant", isPage(stats));
  }
  const ownerPages = ["stats", "menu", "inventory", "tables", "team"];
  for (const role of ["kitchen", "waiter"] as const) {
    const board = await get("/en/kitchen/demo", signedIn[role]);
    check(`${role}: kitchen board 200 with the restaurant`, isPage(board));
    const startButtons = (board.body.match(/>\s*Start preparing\s*</g) ?? []).length;
    if (role === "kitchen") check(`kitchen: sees "Start preparing" on PENDING orders (${pendingCount} pending)`, pendingCount === 0 || startButtons > 0);
    else check('waiter: limited (no "Start preparing" button on the board)', startButtons === 0);
    for (const p of ownerPages) {
      const r = await get(`/en/kitchen/demo/${p}`, signedIn[role]);
      check(`${role}: owner page /${p} -> streamed 404`, r.status === 200 && r.body.includes(NOT_FOUND) && !r.body.includes(`${demo.name} · `), `status ${r.status}`);
    }
  }

  {
    const r = await demoPost({ role: "admin", locale: "en" }, xff(ips.bad));
    check("unknown role -> 303 to /en?demo=unavailable#demo, no cookie", r.status === 303 && r.location === "/en?demo=unavailable#demo" && r.cookies.length === 0, r.location);
    const none = await demoPost({ locale: "en" }, xff(ips.bad));
    check("missing role -> unavailable, no cookie", none.status === 303 && none.location === "/en?demo=unavailable#demo" && none.cookies.length === 0);
    const json = await http("/api/demo-login", { method: "POST", headers: { origin, "content-type": "application/json", "x-forwarded-for": ips.bad }, body: JSON.stringify({ role: "owner", locale: "en" }) });
    check("JSON body -> unavailable (default locale), no cookie", json.status === 303 && json.location === "/fr?demo=unavailable#demo" && json.cookies.length === 0, json.location);
  }
  {
    const r = await demoPost({ role: "kitchen", locale: "en", email: DEMO_CONFIG.emails.owner, password: "x" }, xff(ips.extra));
    const s = await sessionOf(r.cookies);
    check("extra email/password fields are ignored: signed in as kitchen, not owner", r.status === 303 && r.location === "/en/kitchen/demo" && s?.user.email === DEMO_CONFIG.emails.kitchen);
  }
  {
    const r = await demoPost({ role: "kitchen", locale: "zz" }, xff(ips.locale));
    const s = await sessionOf(r.cookies);
    check("bad locale -> default locale /fr, still the kitchen account", r.status === 303 && r.location === "/fr/kitchen/demo" && s?.user.email === DEMO_CONFIG.emails.kitchen, r.location);
  }
  {
    const results: Res[] = [];
    for (let i = 0; i < 6; i++) results.push(await demoPost({ role: "waiter", locale: "en" }, xff(ips.flood)));
    for (const r of results) await sessionOf(r.cookies);
    check("throttle: 5 sign-ins from one client succeed", results.slice(0, 5).every((r) => r.status === 303 && r.location === "/en/kitchen/demo" && !!sessionCookie(r.cookies)));
    const sixth = results[5];
    check("throttle: the 6th within the window -> 303 to /en?demo=busy#demo, no cookie", sixth.status === 303 && sixth.location === "/en?demo=busy#demo" && sixth.cookies.length === 0, sixth.location);
  }

  // No raw IP anywhere: throttle keys and the sessions this run created.
  const buckets = await prisma.throttleBucket.findMany({ where: { key: { startsWith: "demo-login:" } } });
  check("throttle table: no key contains a raw test IP", buckets.every((b) => !Object.values(ips).some((ip) => b.key.includes(ip))) && buckets.every((b) => !/\d+\.\d+\.\d+\.\d+/.test(b.key)));
  check("throttle table: the flood client's bucket is a hash", buckets.some((b) => b.key === `demo-login:ip:${hashClientIp(ips.flood)}`));
  const sessions = await prisma.session.findMany({ where: { token: { in: createdSessionTokens } }, select: { ipAddress: true } });
  check(`sessions created by this run store no IP (${sessions.length} rows)`, sessions.length === createdSessionTokens.length && sessions.every((s) => !s.ipAddress));

  const page = await http("/fr?demo=busy");
  check("landing page with ?demo=busy still 200 (notice is client-side)", page.status === 200);
}

// ---------------------------------------------------------------------------------------------
async function cleanup() {
  console.log("\n-- cleanup --");
  await prisma.throttleBucket.deleteMany({ where: { key: { startsWith: PREFIX } } });
  if (httpBucketKeys.size) await prisma.throttleBucket.deleteMany({ where: { key: { in: [...httpBucketKeys] } } });
  if (createdSessionTokens.length) await prisma.session.deleteMany({ where: { token: { in: createdSessionTokens } } });
  const leftBuckets = await prisma.throttleBucket.count({ where: { OR: [{ key: { startsWith: PREFIX } }, { key: { in: [...httpBucketKeys] } }] } });
  const leftSessions = await prisma.session.count({ where: { token: { in: createdSessionTokens } } });
  check(`zero throttle rows left from this run`, leftBuckets === 0, `${leftBuckets} left`);
  check(`zero sessions left from this run (${createdSessionTokens.length} created)`, leftSessions === 0, `${leftSessions} left`);
}

async function main() {
  await pureChecks();
  await throttleChecks();
  if (BASE) {
    await landingChecks();
    await demoLoginChecks();
  } else {
    console.log("\n(BASE_URL not set: HTTP checks skipped; run through scripts/with-server.ts)");
  }
}

main()
  .catch((e) => {
    failed++;
    const err = e as { name?: string; code?: string };
    console.error("FAIL  test-landing crashed", { name: err?.name, code: err?.code });
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (e) {
      failed++;
      console.error("FAIL  cleanup crashed", { name: (e as Error)?.name });
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed === 0 ? 0 : 1;
    await prisma.$disconnect();
  });
