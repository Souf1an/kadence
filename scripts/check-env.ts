// Validates the environment variables the app needs, without ever printing a value.
// Output: variable name, PASS/FAIL, length, and which rule failed.
//
// Production values (in the shell, see DEPLOY.md):   npm run check:env
// Local development (allows localhost/http):         npx tsx --env-file=.env scripts/check-env.ts --allow-local
import { isPrivateHost } from "../lib/app-url";
import { isValidEmail, isValidHttpsUrl, isValidPhone } from "../lib/contact";
import { parseSigningKey, SIGNING_KEY_VARIABLE } from "../lib/realtime-token";

const allowLocal = process.argv.includes("--allow-local");
let failures = 0;

function report(name: string, problems: string[]) {
  const value = process.env[name];
  const length = value === undefined ? "unset" : `length ${value.length}`;
  if (problems.length === 0) {
    console.log(`PASS  ${name} (${length})`);
  } else {
    failures++;
    console.log(`FAIL  ${name} (${length}): ${problems.join("; ")}`);
  }
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function checkPostgres(name: string, port: string, extra: (u: URL) => string[]) {
  const value = process.env[name]?.trim();
  if (!value) return report(name, ["missing"]);
  const u = parseUrl(value);
  if (!u) return report(name, ["not a valid URL"]);
  const problems: string[] = [];
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") problems.push("must start with postgresql://");
  if (!u.username) problems.push("no user name");
  if (!u.password) problems.push("no password");
  if (u.port !== port) problems.push(`port must be ${port}`);
  if (!u.hostname.endsWith(".pooler.supabase.com")) problems.push("host must be a Supabase pooler (*.pooler.supabase.com)");
  report(name, [...problems, ...extra(u)]);
}

// ---- Database ---------------------------------------------------------------
checkPostgres("DATABASE_URL", "6543", (u) =>
  u.searchParams.get("pgbouncer") === "true" ? [] : ["must include ?pgbouncer=true (transaction pooler)"],
);
checkPostgres("DIRECT_URL", "5432", (u) =>
  u.searchParams.get("pgbouncer") === "true" ? ["session pooler must not use pgbouncer=true"] : [],
);

// ---- Better Auth --------------------------------------------------------------
{
  const name = "BETTER_AUTH_URL";
  const value = process.env[name]?.trim();
  const u = value ? parseUrl(value) : null;
  const problems: string[] = [];
  if (!value) problems.push("missing");
  else if (!u) problems.push("not a valid URL");
  else {
    if (value.endsWith("/")) problems.push("no trailing slash");
    if (u.pathname !== "/" || u.search || u.hash) problems.push("must be an origin only (no path, query or hash)");
    if (!allowLocal) {
      if (u.protocol !== "https:") problems.push("must be https");
      if (isPrivateHost(u.hostname)) problems.push("must not be localhost or a private address (use --allow-local for development)");
    }
  }
  report(name, problems);
}
{
  const name = "BETTER_AUTH_SECRET";
  const value = process.env[name];
  const problems: string[] = [];
  if (!value) problems.push("missing");
  else {
    if (value.length < 32) problems.push("must be at least 32 characters");
    if (value === "better-auth-secret-12345678901234567890") problems.push("is Better Auth's public default secret");
  }
  report(name, problems);
}

// ---- Vercel cron (app/api/keep-alive) ------------------------------------------------
{
  const name = "CRON_SECRET";
  const value = process.env[name];
  const problems: string[] = [];
  if (!value) {
    // Only Vercel needs it; locally the keep-alive route simply answers 401.
    if (!allowLocal) problems.push("missing (the keep-alive route fails closed with 401 without it)");
  } else {
    if (value.length < 32) problems.push("must be at least 32 characters");
    if (value !== value.trim()) problems.push("must not start or end with whitespace");
    // Vercel sends it as an HTTP header value: stick to letters, digits and base64 symbols.
    if (!/^[A-Za-z0-9+/=._~-]+$/.test(value)) problems.push("use only letters, digits and + / = . _ ~ -");
  }
  report(name, problems);
}

// ---- Demo accounts (scripts/seed-demo.ts, app/api/demo-reset) ------------------------------
// Optional. The demo credentials are PUBLIC by design (landing page), so this must be its own
// value, never another secret. Never printed.
{
  const name = "DEMO_PASSWORD";
  const value = process.env[name];
  const problems: string[] = [];
  if (value) {
    if (value.length < 16) problems.push("must be at least 16 characters");
    if (value.length > 128) problems.push("must be at most 128 characters (Better Auth's limit)");
    if (value === process.env.BETTER_AUTH_SECRET) problems.push("must not equal BETTER_AUTH_SECRET");
    if (value === process.env.CRON_SECRET) problems.push("must not equal CRON_SECRET");
  }
  report(name, problems);
}

// ---- Landing page contact details (optional; lib/contact.ts) ------------------------------
// Public by design (NEXT_PUBLIC_, inlined at BUILD time). An invalid value is simply not rendered,
// so these are WARNINGS, never failures. Values are never printed.
{
  const checks: [string, (v: string) => boolean, string][] = [
    ["NEXT_PUBLIC_CONTACT_EMAIL", isValidEmail, "must look like an email address"],
    ["NEXT_PUBLIC_CONTACT_PHONE", isValidPhone, "must match ^\\+?[0-9 ()-]{6,20}$"],
    ["NEXT_PUBLIC_CONTACT_WHATSAPP", (v) => v === "true" || v === "false", 'must be exactly "true" (anything else hides WhatsApp)'],
    ["NEXT_PUBLIC_PORTFOLIO_URL", isValidHttpsUrl, "must be an https URL (shown as the Website link)"],
    ["NEXT_PUBLIC_REPO_URL", isValidHttpsUrl, "must be an https URL"],
    ["NEXT_PUBLIC_LEGAL_URL", isValidHttpsUrl, "must be an https URL (footer: legal notice)"],
  ];
  // No longer read (step 17c: the site names only the organization, lib/brand.ts). Never a failure.
  if (process.env.NEXT_PUBLIC_CONTACT_NAME !== undefined) {
    console.log("INFO  NEXT_PUBLIC_CONTACT_NAME is set but no longer used (ignored); you may remove it");
  }
  for (const [name, valid, rule] of checks) {
    const value = process.env[name];
    if (!value?.trim()) console.log(`INFO  ${name} (unset): optional, not shown on the landing page`);
    else if (valid(value)) console.log(`PASS  ${name} (length ${value.length})`);
    else console.log(`WARN  ${name} (length ${value.length}): ${rule}; it will NOT be shown on the landing page`);
  }
}

// ---- Supabase (public by design) ------------------------------------------------
{
  const name = "NEXT_PUBLIC_SUPABASE_URL";
  const value = process.env[name]?.trim();
  const u = value ? parseUrl(value) : null;
  const problems: string[] = [];
  if (!value) problems.push("missing");
  else if (!u) problems.push("not a valid URL");
  else {
    if (u.protocol !== "https:") problems.push("must be https");
    if (!u.hostname.endsWith(".supabase.co")) problems.push("host must end with .supabase.co");
  }
  report(name, problems);
}
{
  const name = "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY";
  const value = process.env[name]?.trim();
  const problems: string[] = [];
  if (!value) problems.push("missing");
  else if (!value.startsWith("sb_publishable_")) problems.push("must start with sb_publishable_");
  report(name, problems);
}

// ---- Private kitchen channel (optional; lib/realtime-token.ts) -----------------------------
// Without it the board uses the public channel. A signing key: never printed, not even its length.
{
  const value = process.env[SIGNING_KEY_VARIABLE]?.trim();
  if (!value) console.log(`INFO  ${SIGNING_KEY_VARIABLE} (unset): optional, the kitchen board uses the public channel`);
  else if (parseSigningKey(value)) console.log(`PASS  ${SIGNING_KEY_VARIABLE} (a private ES256 key with a key id)`);
  else {
    failures++;
    console.log(`FAIL  ${SIGNING_KEY_VARIABLE}: must be a private ES256 (P-256) JWK with a kid, as one line of JSON`);
  }
}

// ---- No secrets in NEXT_PUBLIC_ variables (they ship to every browser) ------------
function jwtRole(value: string): string | null {
  const parts = value.split(".");
  if (parts.length !== 3 || !parts[0].startsWith("eyJ")) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : "unknown";
  } catch {
    return null;
  }
}

const publicNames = Object.keys(process.env).filter((n) => n.startsWith("NEXT_PUBLIC_")).sort();
const leaks: string[] = [];
for (const name of publicNames) {
  const value = process.env[name] ?? "";
  const reasons: string[] = [];
  if (/SECRET|SERVICE_ROLE|PASSWORD|PRIVATE/i.test(name)) reasons.push("name suggests a secret");
  if (value.startsWith("sb_secret_")) reasons.push("is a Supabase secret key (sb_secret_)");
  if (/service_role/i.test(value)) reasons.push("contains service_role");
  if (jwtRole(value) === "service_role") reasons.push("is a service_role JWT");
  if (/^postgres(ql)?:\/\//i.test(value)) reasons.push("is a database URL");
  if (reasons.length > 0) leaks.push(`${name}: ${reasons.join(", ")}`);
}
if (leaks.length > 0) {
  failures++;
  console.log(`FAIL  NEXT_PUBLIC_* secret check:\n        ${leaks.join("\n        ")}`);
} else {
  console.log(`PASS  NEXT_PUBLIC_* secret check (${publicNames.length} variable(s) inspected)`);
}

console.log(
  failures === 0
    ? `\nAll environment checks passed${allowLocal ? " (--allow-local)" : ""}.`
    : `\n${failures} check(s) failed.`,
);
process.exitCode = failures === 0 ? 0 : 1;
