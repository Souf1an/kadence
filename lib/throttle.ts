// Our own fixed-window throttle (table "ThrottleBucket"), used by /api/demo-login. It exists
// because server-side sign-ins (auth.api.signInEmail without a Request) bypass Better Auth's
// rate limiter, which runs only in its HTTP router.
//
// Rules:
// - ONE atomic statement per token (INSERT ... ON CONFLICT DO UPDATE): simultaneous requests on one
//   key are serialized by the row lock, so exactly `limit` of them are allowed.
// - The window uses the DATABASE clock only (now()), never an application timestamp.
// - Keys never contain a raw IP: clients are keyed by an HMAC-SHA256 of the IP with a secret
//   derived from BETTER_AUTH_SECRET, truncated to 32 hex characters. IPs are never stored or logged.
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { prisma } from "@/lib/prisma";
import { readEnv } from "@/lib/env";

// Takes one token from `key`. Returns true when the request is allowed (count within `limit` for
// the current window). The window restarts when windowStart <= now() - windowSeconds. While denied,
// the count is capped at limit + 1 (it never grows without bound).
export async function takeToken(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  if (!key || key.length > 200) throw new Error("throttle key must be 1 to 200 characters");
  if (!Number.isInteger(limit) || limit < 0 || limit > 1_000_000) throw new Error("throttle limit must be an integer 0..1000000");
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0 || windowSeconds > 86_400) throw new Error("throttle window must be 0..86400 seconds");
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "ThrottleBucket" ("key", "count", "windowStart")
    VALUES (${key}, 1, now())
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "ThrottleBucket"."windowStart" <= now() - make_interval(secs => ${windowSeconds}::double precision) THEN 1
        ELSE LEAST("ThrottleBucket"."count" + 1, ${limit}::int + 1)
      END,
      "windowStart" = CASE
        WHEN "ThrottleBucket"."windowStart" <= now() - make_interval(secs => ${windowSeconds}::double precision) THEN now()
        ELSE "ThrottleBucket"."windowStart"
      END
    RETURNING "count"`;
  return rows[0].count <= limit;
}

// Best-effort housekeeping (called by the daily keep-alive cron): deletes buckets whose window
// started more than a day ago. Returns the number of rows deleted.
export async function cleanupThrottleBuckets(): Promise<number> {
  return prisma.$executeRaw`DELETE FROM "ThrottleBucket" WHERE "windowStart" < now() - interval '1 day'`;
}

// ---- Client identity ------------------------------------------------------------------------

// IPv6 address -> 8 groups (input already validated by isIP).
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const o = v4.slice(1).map(Number);
    s = `${s.slice(0, -v4[0].length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const double = s.indexOf("::");
  const head = (double >= 0 ? s.slice(0, double) : s).split(":").filter(Boolean);
  const tail = double >= 0 ? s.slice(double + 2).split(":").filter(Boolean) : [];
  const fill = double >= 0 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

// Canonical form used for keying: IPv4 as-is; IPv4-mapped IPv6 as IPv4; other IPv6 collapsed to
// its /64 prefix (one subscriber usually holds a whole /64, so rotating inside it does not help).
export function normalizeIp(value: string): string | null {
  const ip = value.trim();
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  const g = ipv6Groups(ip);
  if (!g) return null;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

// The client IP, or null when no single trustworthy address can be determined. Vercel overwrites
// x-forwarded-for with the one public client address (its docs: "we currently overwrite the
// X-Forwarded-For header and do not forward external IPs ... to prevent IP spoofing"), so there it
// holds exactly one entry. Anything else (missing, a chain, garbage) -> null -> shared bucket.
// LOCALLY the header is spoofable: `next start` passes a client-sent value through.
export function clientIpFrom(headers: Headers): string | null {
  const raw = headers.get("x-forwarded-for");
  if (!raw) return null;
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length === 1 ? normalizeIp(parts[0]) : null;
}

// HMAC-SHA256(ip) with a key derived from BETTER_AUTH_SECRET under a fixed label; 32 hex chars.
export function hashClientIp(ip: string): string {
  const secret = readEnv("BETTER_AUTH_SECRET");
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for the throttle key");
  const derived = createHmac("sha256", secret).update("kadence:throttle-client-key:v1").digest();
  return createHmac("sha256", derived).update(ip).digest("hex").slice(0, 32);
}

// ---- Demo login gate ------------------------------------------------------------------------

export const DEMO_LOGIN_LIMITS = {
  client: { limit: 5, windowSeconds: 60 }, // per client (hashed IP)
  unknown: { limit: 10, windowSeconds: 60 }, // shared by every client without a trustworthy IP
  global: { limit: 30, windowSeconds: 60 }, // all demo sign-ins together
} as const;

export function demoLoginKeys(headers: Headers, prefix = "demo-login") {
  const ip = clientIpFrom(headers);
  return {
    client: ip ? `${prefix}:ip:${hashClientIp(ip)}` : `${prefix}:unknown`,
    clientLimit: ip ? DEMO_LOGIN_LIMITS.client : DEMO_LOGIN_LIMITS.unknown,
    global: `${prefix}:global`,
  };
}

// True when this demo sign-in may proceed. The client bucket is checked first, so a throttled
// client never uses up the global budget. `prefix` lets tests use throwaway keys.
export async function demoLoginAllowed(headers: Headers, prefix = "demo-login"): Promise<boolean> {
  const keys = demoLoginKeys(headers, prefix);
  if (!(await takeToken(keys.client, keys.clientLimit.limit, keys.clientLimit.windowSeconds))) return false;
  return takeToken(keys.global, DEMO_LOGIN_LIMITS.global.limit, DEMO_LOGIN_LIMITS.global.windowSeconds);
}
