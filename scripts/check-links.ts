// Static check (no database, no browser): no internal link or redirect is written without the language. A link such as
// "/kitchen/x" makes the proxy redirect every click and prefetch. Use Link, useRouter, redirect or getPathname from
// @/i18n/navigation, which add it.
//   npm run check:links
// It reads app/, components/ and lib/. A new file is held to the dashboard rules unless it is listed as public below.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
// Pages and components outside the dashboard: they write the language into the path themselves ("/${locale}/…").
const PUBLIC = [
  /^app\/\[locale\]\/(invite|privacy|sign-in|r)\//,
  /^app\/\[locale\]\/(page|layout|error|not-found)\.tsx$/,
  /^components\/(auth|landing|customer)\//,
  /^components\/(phone-reveal|demo-notice|menu-with-cart)\.tsx$/,
];
// A Server Action cannot read the locale from the root params; the invitation flow is not part of the dashboard.
const ALLOWED = new Set(["lib/accept-invite.ts: redirect from next/navigation"]);

const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return path === "app/generated" || path === "app/api" ? [] : files(path);
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });

// the value of an attribute that starts at `at`: "…" or a balanced {…}
function value(source: string, at: number): string {
  if (source[at] !== "{") return source.slice(at, source.indexOf(source[at], at + 1) + 1);
  let depth = 0;
  for (let i = at; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(at, i + 1);
  }
  return source.slice(at);
}

// "/…" or `/…` that neither starts with the language nor is an API route
const unprefixed = (v: string) => /^\{?\s*["'`]\/(?!\$\{(locale|l)\}|(en|fr|ar)(\/|["'`?#])|api\/|\/)/.test(v);

export function problems(path: string, source: string): string[] {
  const found: string[] = [];
  const add = (what: string, index: number) => {
    if (!ALLOWED.has(`${path}: ${what}`)) found.push(`${path}:${source.slice(0, index).split("\n").length}: ${what}`);
  };
  const dashboard = !PUBLIC.some((p) => p.test(path));
  for (const m of source.matchAll(/import\s+(?:type\s+)?([^;]*?)\s+from\s+["'](next\/link|next\/navigation)["']/g)) {
    if (m[2] === "next/link") add("import from next/link", m.index);
    else {
      for (const name of ["redirect", "permanentRedirect"]) if (new RegExp(`\\b${name}\\b`).test(m[1])) add(`${name} from next/navigation`, m.index);
      // next/navigation's router is fine for refresh(), back() and forward(); it must not be given a path
      if (/\buseRouter\b/.test(m[1])) for (const c of source.matchAll(/\brouter\.(push|replace|prefetch)\(/g)) add(`router.${c[1]} with next/navigation's useRouter`, c.index);
    }
  }
  for (const m of source.matchAll(/<a\s(?:(?!<\/a>|<a\s)[\s\S])*?\bhref=/g)) {
    const v = value(source, m.index + m[0].length);
    // in the dashboard a plain <a> is only for an anchor on the same page or a table's customer URL (the QR one)
    if (dashboard ? !/^(["']#|\{`#|\{tableUrl\()/.test(v) : unprefixed(v)) add(`<a href=${v.slice(0, 60)}>`, m.index);
  }
  for (const m of source.matchAll(/\blocation\.(?:assign\(|replace\(|href\s*=\s*)\s*/g)) {
    if (unprefixed(source.slice(m.index + m[0].length, m.index + m[0].length + 40))) add("window.location to a path without the language", m.index);
  }
  return found;
}

const all = ["app", "components", "lib"].flatMap(files);
const found = all.flatMap((f) => problems(relative(ROOT, join(ROOT, f)).replace(/\\/g, "/"), readFileSync(join(ROOT, f), "utf8")));
for (const f of found) console.log(`FAIL  ${f}`);
console.log(found.length ? `\n${found.length} link(s) without the language: use @/i18n/navigation` : `PASS  ${all.length} files: every internal link and redirect carries the language`);
process.exit(found.length ? 1 : 0);
