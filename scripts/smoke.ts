// Read-only smoke test against a running deployment. Never creates data:
// only GET requests, plus ONE POST to the sign-up endpoint that must be rejected
// (sent with an empty body, so even if it were reachable no account could be created).
// Never prints response bodies, cookies or the table code.
//
//   BASE_URL      required, e.g. https://your-domain or http://localhost:3100
//   SLUG          optional, a real restaurant slug (positive checks)
//   TABLE_CODE    optional, one real table code of that restaurant (positive checks)
//   RESTAURANT_NAME optional, expected on the menu page (defaults to checking the slug)
//   RECIPE_PROBE  optional, a word from a private recipe note: must not appear on public pages
//
// Run: $env:BASE_URL="https://your-domain"; npm run smoke
import { readFileSync } from "node:fs";

const LOCALES = ["en", "fr", "ar"] as const;

const baseInput = process.env.BASE_URL?.trim().replace(/\/+$/, "");
const slug = process.env.SLUG?.trim();
const code = process.env.TABLE_CODE?.trim();
const restaurantName = process.env.RESTAURANT_NAME?.trim();
const probe = process.env.RECIPE_PROBE?.trim();

if (!baseInput) {
  console.error("Set BASE_URL (e.g. https://your-domain).");
  process.exit(2);
}
const base: string = baseInput;

let failures = 0;
let skipped = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}
function skip(label: string, why: string) {
  skipped++;
  console.log(`SKIP  ${label}  (${why})`);
}

// Shown in output instead of the real path, so the table code is never printed.
const shown = (path: string) => (code ? path.split(code).join("<code>") : path);

async function get(path: string) {
  const res = await fetch(base + path, { redirect: "manual", headers: { "accept-language": "en" } });
  const body = await res.text();
  return { status: res.status, location: res.headers.get("location") ?? "", body };
}

// With Cache Components, a redirect() or notFound() inside Suspense can happen after
// the 200 status was streamed; Next then signals it inside the HTML instead.
const streamedRedirectTo = (body: string, target: string) =>
  new RegExp(`__next-page-redirect[^>]*${target}|NEXT_REDIRECT;[^"]*${target}`).test(body);
const looksNotFound = (body: string) =>
  /NEXT_HTTP_ERROR_FALLBACK;404|<title>404|This page could not be found/i.test(body);

async function main() {
  console.log(`Smoke test against ${base}\n`);

  // ---- Public pages -----------------------------------------------------------
  for (const l of LOCALES) {
    const r = await get(`/${l}`);
    check(`GET /${l} -> 200`, r.status === 200, `status ${r.status}`);
  }
  {
    const r = await get("/");
    check(
      "GET / redirects to a locale",
      r.status >= 300 && r.status < 400 && /\/(en|fr|ar)(\/|$)/.test(r.location),
      `status ${r.status}`,
    );
  }

  // ---- Staff area while anonymous -------------------------------------------------
  {
    const path = `/en/kitchen/${encodeURIComponent(slug ?? "smoke-no-such-restaurant")}`;
    const r = await get(path);
    const header = r.status >= 300 && r.status < 400 && r.location.includes("/sign-in");
    const streamed = r.status === 200 && streamedRedirectTo(r.body, "/sign-in");
    check(
      `GET ${path} anonymous -> redirect to sign-in`,
      header || streamed,
      header ? `status ${r.status}` : streamed ? "streamed redirect" : `status ${r.status}, no redirect`,
    );
    // The column titles also exist as JSON in the serialized translation messages, so
    // look for RENDERED headings (">Preparing<") and for the restaurant's name, which
    // only a real board would show (the anonymous redirect happens before any lookup).
    const renderedBoard = />\s*(Preparing|En préparation|قيد التحضير)\s*</.test(r.body);
    const showsName = restaurantName ? r.body.includes(restaurantName) : false;
    check("...and no order board in the response", !renderedBoard && !showsName);
  }

  // ---- Auth endpoint allowlist ---------------------------------------------------------
  {
    const r = await get("/api/auth/get-session");
    check("GET /api/auth/get-session -> 200", r.status === 200, `status ${r.status}`);
  }
  {
    const res = await fetch(`${base}/api/auth/sign-up/email`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", origin: base },
      body: "{}", // empty on purpose: can never create an account
    });
    await res.text();
    check("POST /api/auth/sign-up/email -> 404 (public sign-up closed)", res.status === 404, `status ${res.status}`);
  }
  {
    const r = await get("/api/auth/smoke-unknown-endpoint");
    check("GET /api/auth/<unknown> -> 404", r.status === 404, `status ${r.status}`);
  }

  // ---- Keep-alive cron endpoint: never open without the secret ---------------------------------
  {
    const r = await get("/api/keep-alive");
    check("GET /api/keep-alive without Authorization -> 401", r.status === 401, `status ${r.status}`);
  }

  // ---- Demo-reset cron endpoint: never open without the secret ---------------------------------
  {
    const r = await get("/api/demo-reset");
    check("GET /api/demo-reset without Authorization -> 401", r.status === 401, `status ${r.status}`);
  }

  // ---- Landing page and one-click demo sign-in ------------------------------------------------
  for (const l of LOCALES) {
    const r = await get(`/${l}`);
    const forms = (r.body.match(/action="\/api\/demo-login"/g) ?? []).length;
    check(`GET /${l} landing page -> 200 with 3 demo sign-in forms`, r.status === 200 && forms === 3, `status ${r.status}, ${forms} form(s)`);
  }
  {
    const r = await get("/api/demo-login");
    check("GET /api/demo-login -> 405 (POST only)", r.status === 405, `status ${r.status}`);
  }

  // ---- Public menu (needs SLUG and TABLE_CODE) ----------------------------------------------
  if (!slug || !code) {
    skip("menu page checks", "set SLUG and TABLE_CODE");
    return;
  }
  const s = encodeURIComponent(slug);
  const menus: Record<string, string> = {};
  for (const l of LOCALES) {
    const path = `/${l}/r/${s}/t/${encodeURIComponent(code)}`;
    const r = await get(path);
    menus[l] = r.body;
    const expected = restaurantName ?? slug;
    check(`GET ${shown(path)} -> 200 with the restaurant`, r.status === 200 && r.body.includes(expected), `status ${r.status}`);
  }
  for (const [label, bad] of [["malformed code", "x"], ["unknown 12-character code", "zzzzzzzzzzzz"]] as const) {
    const path = `/en/r/${s}/t/${bad}`;
    const r = await get(path);
    const real404 = r.status === 404;
    const streamed404 = r.status === 200 && looksNotFound(r.body);
    check(
      `GET ${path} (${label}) -> 404`,
      real404 || streamed404,
      real404 ? "status 404" : streamed404 ? "status 200, streamed not-found page" : `status ${r.status}`,
    );
  }

  // ---- Leak tests -----------------------------------------------------------------------------
  // The word also appears as a translation-message KEY (the editor's field label is sent
  // to every page by NextIntlClientProvider). Allow exactly those label occurrences;
  // anything else (e.g. "recipeNotes":null or recipe text) is a leak of the column.
  const labels = (["en", "fr", "ar"] as const).map(
    (l) => (JSON.parse(readFileSync(`messages/${l}.json`, "utf8")) as { MenuEditor: { recipeNotes: string } }).MenuEditor.recipeNotes,
  );
  const unexpected = Object.values(menus).flatMap((html) =>
    [...html.matchAll(/recipeNotes\\?"\s*:\s*\\?"?/g)].filter((m) => {
      const after = html.slice(m.index! + m[0].length, m.index! + m[0].length + 200).replace(/\\u0026/g, "&");
      return !labels.some((label) => after.startsWith(label.slice(0, 30)));
    }),
  );
  const bare = Object.values(menus).some((html) => /recipeNotes(?!\\?"\s*:)/.test(html));
  check(
    'public menu HTML has no "recipeNotes" field (only the translated editor label)',
    unexpected.length === 0 && !bare,
    unexpected.length || bare ? `${unexpected.length} unexpected occurrence(s)${bare ? ", plus a bare mention" : ""}` : "",
  );
  if (probe) {
    const leaked = Object.entries(menus).filter(([, html]) => html.toLowerCase().includes(probe.toLowerCase()));
    check(
      "RECIPE_PROBE word absent from /en, /fr and /ar menu pages",
      leaked.length === 0,
      leaked.length ? `found on: ${leaked.map(([l]) => l).join(", ")}` : "",
    );
  } else {
    skip("recipe leak probe", "set RECIPE_PROBE to a word from a private recipe");
  }
}

main()
  .catch((error) => {
    failures++;
    console.error("FAIL  could not complete:", error instanceof Error ? error.message : error);
  })
  .finally(() => {
    console.log(
      failures === 0
        ? `\nAll smoke checks passed${skipped ? ` (${skipped} skipped)` : ""}.`
        : `\n${failures} smoke check(s) failed.`,
    );
    process.exitCode = failures === 0 ? 0 : 1;
  });
