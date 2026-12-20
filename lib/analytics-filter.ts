// Vercel Web Analytics allowlist (public landing page only). Passed as `beforeSend`: the script stays on the
// page's window after an in-app navigation, so this is what stops anything else from being sent. Only a page
// view of /fr, /en or /ar goes out, as origin + path (no query string, no hash). Everything else: null.
// Pure: scripts/test-analytics.ts checks it directly.
import { routing } from "../i18n/routing";

const LANDING_PATHS = new Set<string>(routing.locales.map((l) => `/${l}`));

export function landingOnly<E extends { type: string; url: string }>(event: E): E | null {
  if (event.type !== "pageview") return null; // no custom events
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }
  if (!LANDING_PATHS.has(url.pathname)) return null;
  return { ...event, url: url.origin + url.pathname };
}
