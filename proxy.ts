import createMiddleware from "next-intl/middleware";
import type { NextRequest } from "next/server";
import { routing } from "./i18n/routing";
import { actionPostRefusal, shouldRefuseActionPost } from "./lib/action-post-guard";

const intl = createMiddleware(routing);

export default function proxy(request: NextRequest) {
  // BEFORE next-intl: refuse no-JavaScript form posts to pages (workaround for vercel/next.js#99756;
  // see lib/action-post-guard.ts). Everything else, including GET locale redirects, is unchanged.
  if (shouldRefuseActionPost(request.method, request.nextUrl.pathname, request.headers)) return actionPostRefusal();
  return intl(request);
}

export const config = {
  // Everything except /api, /_next, /_vercel and files with a dot
  matcher: "/((?!api|trpc|_next|_vercel|.*\\..*).*)",
};
