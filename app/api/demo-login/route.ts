import { hasLocale } from "next-intl";
import { auth } from "@/lib/auth";
import { routing } from "@/i18n/routing";
import { getAppUrl } from "@/lib/app-url";
import { DEMO_CONFIG, demoPassword } from "@/lib/demo-config";
import { demoLoginAllowed } from "@/lib/throttle";
import { freshenDemoBySlug } from "@/lib/demo-freshen";

// One-click demo sign-in from the landing page (step 17b). POST only, form fields `role` (owner,
// kitchen, waiter) and `locale`; nothing else is read (an email field is ignored). The email comes
// from lib/demo-config.ts and the password from DEMO_PASSWORD, which is read only here and never
// sent to the client or logged.
//
// - CSRF: the Origin header must name this host (the request's or getAppUrl()'s); a missing or
//   foreign Origin, or Sec-Fetch-Site: cross-site, gets 403. Better Auth's own origin check does not
//   run for server-side calls (no Request object), so this check is ours.
// - Throttle (lib/throttle.ts): server-side sign-ins bypass Better Auth's rate limiter.
// - Only the user-agent header is passed to Better Auth, so the session row stores no visitor IP.
// - Success: 303 to the role's page with Better Auth's Set-Cookie headers forwarded unchanged.
//   Failure: 303 to /<locale>?demo=unavailable|busy#demo; no library error text reaches the user.
// Outside /api/auth (not behind the allowlist) and outside the next-intl proxy (matcher skips /api).

const ROLES = ["owner", "kitchen", "waiter"] as const;
type DemoRole = (typeof ROLES)[number];
const isRole = (v: unknown): v is DemoRole => typeof v === "string" && (ROLES as readonly string[]).includes(v);

const NO_STORE = { "Cache-Control": "no-store" };

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function originAllowed(request: Request): boolean {
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  const originHost = hostOf(origin);
  if (!originHost) return false;
  const allowed = new Set<string>();
  const requestHost = hostOf(request.url);
  if (requestHost) allowed.add(requestHost);
  const hostHeader = request.headers.get("host")?.toLowerCase();
  if (hostHeader) allowed.add(hostHeader);
  try {
    const appHost = hostOf(getAppUrl().url);
    if (appHost) allowed.add(appHost);
  } catch {
    // getAppUrl throws in production without BETTER_AUTH_URL; the request host still counts.
  }
  return allowed.has(originHost);
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST", ...NO_STORE } });
}

export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return new Response("Forbidden", { status: 403, headers: NO_STORE });
  }

  let form: FormData | null = null;
  try {
    form = await request.formData();
  } catch {
    form = null; // not a form body
  }
  const rawLocale = form?.get("locale");
  const locale = typeof rawLocale === "string" && hasLocale(routing.locales, rawLocale) ? rawLocale : routing.defaultLocale;
  const back = (reason: "unavailable" | "busy") => seeOther(`/${locale}?demo=${reason}#demo`);

  const role = form?.get("role");
  if (!isRole(role)) return back("unavailable");

  try {
    if (!(await demoLoginAllowed(request.headers))) return back("busy");

    const userAgent = request.headers.get("user-agent");
    const result = await auth.api.signInEmail({
      body: { email: DEMO_CONFIG.emails[role], password: demoPassword() },
      headers: new Headers(userAgent ? { "user-agent": userAgent.slice(0, 512) } : {}),
      asResponse: true,
    });
    const cookies = result.headers.getSetCookie();
    if (!result.ok || cookies.length === 0) return back("unavailable");

    // Keep the demo board meaningful all day (lib/demo-freshen.ts): at most once per 10 minutes, times only.
    // Never throws; during a demo reset it gives up after 3 to 3.5 s and the sign-in goes on.
    await freshenDemoBySlug(DEMO_CONFIG.slug);

    const slug = encodeURIComponent(DEMO_CONFIG.slug);
    const target = role === "owner" ? `/${locale}/kitchen/${slug}/stats` : `/${locale}/kitchen/${slug}`;
    const response = seeOther(target);
    for (const cookie of cookies) response.headers.append("Set-Cookie", cookie);
    return response;
  } catch (error) {
    // Name and code only (DEMO_PASSWORD errors, Prisma or Better Auth errors never reach the user).
    const e = error as { name?: string; code?: string };
    console.error("demo-login failed", { name: e?.name, code: e?.code });
    return back("unavailable");
  }
}
