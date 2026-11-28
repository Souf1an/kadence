// Refuses form posts WITHOUT the Next-Action header to page routes (pure decision; proxy.ts applies it).
//
// Why: a workaround for vercel/next.js#99756 on Next.js 16.4.x with Cache Components. Every restaurant's
// menu page shares one cached page shell; a revalidating action makes it stale, and a no-JavaScript
// (progressive-enhancement) post of a useActionState form then never gets a response (it hangs until the
// platform's function time limit), for EVERY restaurant on that route (HANDOFF 9l,
// scripts/probe-action-hang.ts). The upstream fix (PR #100740) is not in a stable release yet.
//
// A browser WITH JavaScript always sends the header: React intercepts the form submit and calls the
// action through Next's callServer, whose fetch sets `next-action` (next/dist/client/components/
// router-reducer/reducers/server-action-reducer.js). A POST to a page WITHOUT it is the no-JS path
// (next/dist/server/lib/server-action-request-meta.js: no header + multipart/urlencoded body). Staff and
// customer forms therefore require JavaScript. Do NOT remove this before the fixed Next.js release has
// been tested with scripts/probe-action-hang.ts in a throwaway copy WITHOUT the guard (DEPLOY.md).
// There is deliberately no switch to turn it off.

export const ACTION_HEADER = "next-action";
export const REFUSAL_TEXT = "JavaScript is required for this action.";

// Mirrors proxy.ts's matcher "/((?!api|trpc|_next|_vercel|.*\\..*).*)": those paths never reach the
// proxy; they are excluded here as well so the function is correct on its own (a test keeps the two equal).
const MATCHER_EXCLUDED = /^\/(?:api|trpc|_next|_vercel|.*\..*)/;

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

function hasHeader(headers: HeaderSource, name: string): boolean {
  if (typeof Headers !== "undefined" && headers instanceof Headers) return headers.has(name); // case-insensitive
  const wanted = name.toLowerCase();
  return Object.entries(headers).some(([k, v]) => k.toLowerCase() === wanted && v !== undefined);
}

/** True when this request must be refused with 405: a POST to a page route without Next-Action. */
export function shouldRefuseActionPost(method: string, pathname: string, headers: HeaderSource): boolean {
  if (method.toUpperCase() !== "POST") return false; // GET, HEAD, OPTIONS, ... unchanged
  if (pathname.startsWith("/__")) return false; // Next's dev internals (e.g. /__nextjs_original-stack-frames)
  if (MATCHER_EXCLUDED.test(pathname)) return false; // /api, /trpc, /_next, /_vercel, files with a dot
  return !hasHeader(headers, ACTION_HEADER);
}

/** The refusal: 405, no redirect, never cached, a tiny plain-text body. */
export function actionPostRefusal(): Response {
  return new Response(REFUSAL_TEXT, {
    status: 405,
    headers: { Allow: "GET, HEAD", "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}
