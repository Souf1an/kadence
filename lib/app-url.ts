// The app's public base URL, from BETTER_AUTH_URL (also used for invite links).
// `isPublic` is false when customers' phones could not reach it: localhost,
// .local hosts, private IP ranges, or plain http.
import { requireInProduction } from "@/lib/env";

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, ""); // strip IPv6 brackets
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "::") return true;
  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return (
    a === 10 || // 10.0.0.0/8
    a === 127 || // loopback
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 169 && b === 254) || // link-local
    (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
  );
}

// In production a missing BETTER_AUTH_URL throws (see lib/env.ts) instead of
// silently producing localhost links; development keeps the localhost fallback.
export function getAppUrl(): { url: string; isPublic: boolean } {
  const url = (requireInProduction("BETTER_AUTH_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
  let isPublic = false;
  try {
    const parsed = new URL(url);
    isPublic = parsed.protocol === "https:" && !isPrivateHost(parsed.hostname);
  } catch {
    isPublic = false; // not a valid URL
  }
  return { url, isPublic };
}
