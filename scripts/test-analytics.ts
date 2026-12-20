// Vercel Web Analytics, the parts that need no server:  npx tsx scripts/test-analytics.ts
//   - the allowlist (lib/analytics-filter.ts): only landing page views, no query string, no hash;
//   - only the landing page renders the component, only behind VERCEL_ENV=production.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { landingOnly } from "../lib/analytics-filter";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

const O = "https://site.example.com";
const send = (url: string, type = "pageview") => landingOnly({ type, url })?.url ?? null;

for (const l of ["fr", "en", "ar"]) {
  check(`/${l} is sent as it is`, send(`${O}/${l}`) === `${O}/${l}`, String(send(`${O}/${l}`)));
  check(`/${l}: query and hash are removed`, send(`${O}/${l}?demo=busy&email=a%40b.c#contact`) === `${O}/${l}`);
}
for (const path of [
  "/", "/de", "/frx", "/fr/", "/fr/sign-in", "/en/sign-in?next=%2Ffr", "/en/invite/abcdefghij", "/invite/abcdefghij",
  "/en/r/demo/t/demotable1", "/r/demo/t/demotable1", "/en/kitchen", "/en/kitchen/demo", "/en/kitchen/demo/stats?range=7d",
  "/en/kitchen/demo/tables/print", "/ar/kitchen/demo/team", "/fr/privacy", "/en/privacy", "/ar/privacy", "/api/demo-login", "/en/fr", "/en%2Fkitchen",
]) check(`${path} sends nothing`, send(O + path) === null, String(send(O + path)));
check("a landing URL used as a query on another page sends nothing", send(`${O}/en/sign-in?u=/fr`) === null);
check("custom events send nothing, even on the landing", send(`${O}/fr`, "event") === null);
check("an unreadable URL sends nothing", send("not a url") === null);

// Who imports what.
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? (d.name === "generated" ? [] : walk(join(dir, d.name))) : /\.(ts|tsx)$/.test(d.name) ? [join(dir, d.name)] : [],
  );
const files = ["app", "components", "lib", "i18n"].flatMap(walk).concat("proxy.ts", "next.config.ts");
const using = (re: RegExp) => files.filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => relative(".", f).replaceAll("\\", "/")).sort();
const pkg = using(/from "@vercel\/(analytics|speed-insights)/);
check("@vercel/analytics is imported by the landing component only", pkg.join() === "components/landing/analytics.tsx", pkg.join());
const users = using(/components\/landing\/analytics"/);
check("that component is used by the landing page only", users.join() === "app/[locale]/page.tsx", users.join());
const page = readFileSync("app/[locale]/page.tsx", "utf8");
check("it renders only when VERCEL_ENV is production", page.includes('{process.env.VERCEL_ENV === "production" && <LandingAnalytics />}') && page.split("<LandingAnalytics").length === 2);
check("no Speed Insights package", !readFileSync("package.json", "utf8").includes("speed-insights"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
