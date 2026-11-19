import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";

const handler = toNextJsHandler(auth);

// Only these endpoints are reachable from the internet.
const ALLOWED = new Set([
  "GET /api/auth/get-session",
  "POST /api/auth/sign-in/email",
  "POST /api/auth/sign-out",
]);

function isAllowed(request: Request) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "").toLowerCase();
  return ALLOWED.has(`${request.method} ${path}`);
}

const notFound = () => new Response("Not found", { status: 404 });

export async function GET(request: Request) {
  return isAllowed(request) ? handler.GET(request) : notFound();
}

export async function POST(request: Request) {
  return isAllowed(request) ? handler.POST(request) : notFound();
}