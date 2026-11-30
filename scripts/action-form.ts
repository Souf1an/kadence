// Shared helper for HTTP tests that call REAL server actions. callAction() is the JavaScript path (what
// every real browser sends); postAction()/postRaw() are the no-JavaScript (progressive-enhancement) path,
// which proxy.ts now REFUSES with 405 (lib/action-post-guard.ts, workaround for vercel/next.js#99756):
// use them only to test that refusal. React renders each server-action form with hidden fields:
//   $ACTION_REF_<n>, $ACTION_<n>:0 = {"id":"<action id>","bound":"$@1"}, $ACTION_<n>:1 = JSON bound arguments,
//   and $ACTION_KEY for useActionState forms.
// Posting those fields (plus the form's own inputs) to the page URL runs the action with its real
// permission check (getOwnerContext / getStaffContext from the session cookie). Because the bound
// arguments travel as plain JSON, a test can also send OTHER arguments (another restaurant's slug or
// ids) or replay one user's form with another user's cookie, and prove the gate refuses it.
// Only for tests against a local production server (scripts/with-server.ts). Never prints cookies.
// Every request has a 60-second timeout, so a hanging request fails the test clearly instead of waiting
// for the runtime's 5-minute default.
import { readFileSync } from "node:fs";
import { testIp } from "./test-ips";

const TIMEOUT_MS = 60_000;

export type RenderedAction = { id: string; bound: unknown[]; label: string; fields: string[]; hasKey: boolean };

let manifest: Record<string, { exportedName: string }> | undefined;
/**
 * The exported name of a rendered action, from the build's server reference manifest. Pick forms by NAME:
 * different actions share a bound-argument shape, and the page streams, so the order of forms in the HTML is
 * not the order on screen.
 */
export function actionName(id: string): string | undefined {
  manifest ??= (JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8")) as { node: Record<string, { exportedName: string }> }).node;
  return manifest[id]?.exportedName;
}

const decode = (v: string) =>
  v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Every server-action form in a page: action id, bound arguments, button label/aria-label, field names. */
export function renderedActions(html: string): RenderedAction[] {
  const out: RenderedAction[] = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const body = m[1];
    const inputs = [...body.matchAll(/<input\b[^>]*>/g)].map((x) => x[0]);
    const value = (re: RegExp) => {
      const tag = inputs.find((t) => re.test(/name="([^"]+)"/.exec(t)?.[1] ?? ""));
      return tag ? decode(/value="([^"]*)"/.exec(tag)?.[1] ?? "") : null;
    };
    const ref = value(/^\$ACTION_\d+:0$/);
    const args = value(/^\$ACTION_\d+:1$/);
    if (!ref) continue;
    const id = (JSON.parse(ref) as { id: string }).id;
    const bound = args ? (JSON.parse(args) as unknown[]) : [];
    const button = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(body);
    const aria = button ? /aria-label="([^"]*)"/.exec(button[1])?.[1] : undefined;
    const text = button ? decode(button[2].replace(/<[^>]+>/g, "").trim()) : "";
    const fields = [...body.matchAll(/<(?:input|select|textarea)\b[^>]*name="([^"$][^"]*)"/g)].map((x) => x[1]);
    out.push({ id, bound, label: aria ? decode(aria) : text, fields, hasKey: inputs.some((t) => /name="\$ACTION_KEY"/.test(t)) });
  }
  return out;
}

export async function signIn(base: string, origin: string, email: string, password: string, ip: string): Promise<string> {
  const r = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-forwarded-for": ip },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await r.arrayBuffer();
  if (r.status !== 200) throw new Error(`sign-in failed with ${r.status}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

export async function getPage(base: string, path: string, cookie?: string) {
  const r = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: r.status, html: await r.text() };
}

/** POST one server action as a no-JavaScript form submission. Returns status, Location and body. */
export async function postAction(opts: {
  base: string; path: string; cookie?: string; id: string; bound: unknown[];
  fields?: Record<string, string>; withKey?: boolean;
}) {
  const form = new FormData();
  form.set("$ACTION_REF_1", "");
  form.set("$ACTION_1:0", JSON.stringify({ id: opts.id, bound: "$@1" }));
  form.set("$ACTION_1:1", JSON.stringify(opts.bound));
  if (opts.withKey) form.set("$ACTION_KEY", "k0");
  for (const [k, v] of Object.entries(opts.fields ?? {})) form.set(k, v);
  const headers: Record<string, string> = { origin: new URL(opts.base).origin }; // Next's server-action Origin check
  if (opts.cookie) headers.cookie = opts.cookie;
  const r = await fetch(`${opts.base}${opts.path}`, { method: "POST", redirect: "manual", headers, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: r.status, location: r.headers.get("location"), html: await r.text() };
}

/** Every form's hidden $ACTION fields EXACTLY as rendered (for replaying a form, even one whose bound
 *  arguments Next encrypted because it was bound in a Server Component), with its button label. */
export function renderedForms(html: string): { label: string; hidden: Record<string, string> }[] {
  const out: { label: string; hidden: Record<string, string> }[] = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const hidden: Record<string, string> = {};
    for (const t of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = /name="([^"]+)"/.exec(t[0])?.[1];
      if (name?.startsWith("$ACTION")) hidden[name] = decode(/value="([^"]*)"/.exec(t[0])?.[1] ?? "");
    }
    if (Object.keys(hidden).length === 0) continue;
    const button = /<button\b[^>]*>([\s\S]*?)<\/button>/.exec(m[1]);
    out.push({ label: button ? decode(button[1].replace(/<[^>]+>/g, "").trim()) : "", hidden });
  }
  return out;
}

/** POST a rendered form's hidden fields as they are (plus optional inputs), with any cookie. */
export async function postRaw(base: string, path: string, hidden: Record<string, string>, cookie?: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...hidden, ...fields })) form.set(k, v);
  const headers: Record<string, string> = { origin: new URL(base).origin };
  if (cookie) headers.cookie = cookie;
  const r = await fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: r.status, location: r.headers.get("location"), html: await r.text() };
}

// The JavaScript path (what a browser WITH JavaScript sends): header Next-Action: <id> and the arguments
// encoded by React's encodeReply, loaded from the copy Next bundles (test-only use of a Next internal
// path; it must match the installed Next version). The response carries the action's return value, so a
// test can check an exact error code with replyHas(text, '"error":"NAME_TAKEN"').
// Arguments: the bound ones as RENDERED, then the FormData. For useActionState forms the rendered bound
// arguments already end with the previous state (e.g. [slug, categoryId, null]), so it is never added twice.
// A redirect() in the action comes back as 200 with an `x-action-redirect: <url>;<type>` header (Next's
// fetch-action path), returned here as `actionRedirect`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { encodeReply } = require("next/dist/compiled/react-server-dom-turbopack/client.node") as { encodeReply: (v: unknown) => Promise<FormData | string> };

// `ip`: the client address presented in x-forwarded-for (scripts/test-ips.ts; default: the process's
// fixed test address; null: no header, the throttle's shared "unknown" bucket).
export async function callAction(opts: {
  base: string; path: string; cookie?: string; id: string; bound: unknown[];
  fields?: Record<string, string>; ip?: string | null;
}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(opts.fields ?? {})) fd.set(k, v);
  const body = await encodeReply([...opts.bound, fd]);
  const headers: Record<string, string> = { origin: new URL(opts.base).origin, "next-action": opts.id, accept: "text/x-component" };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.ip !== null) headers["x-forwarded-for"] = testIp(opts.ip);
  const r = await fetch(`${opts.base}${opts.path}`, { method: "POST", redirect: "manual", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: r.status, text: await r.text(), actionRedirect: r.headers.get("x-action-redirect") };
}

export const replyHas = (text: string, fragment: string) => text.includes(fragment);

/** True when the (HTML-escaped) page contains this exact text. */
export const htmlHas = (html: string, text: string) => decode(html).includes(text);
