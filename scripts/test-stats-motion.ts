// Sales motion, step 2 (Dec 18): the parts that need no browser and no database. Run: npx tsx scripts/test-stats-motion.ts
//   - React keys for the Top dishes (lib/stats-keys.ts): unique even for equal names, and tied to the dish;
//   - the Sales motion CSS moves things with transform or opacity only; @starting-style only behind the flag set after the first paint (unguarded it would animate on
//     first load); reduced motion removes every transition (global rule);
//   - the markup keys bars by index and no longer sets heights or widths inline.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dishKeys } from "../lib/stats-keys";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// ---- keys ----
const uniq = (a: string[]) => new Set(a).size === a.length;
const live = [{ id: "a1", name: "Twin" }, { id: "b2", name: "Twin" }, { id: "c3", name: "Mint tea" }];
check("two live dishes with the same name get different keys (their ids)", uniq(dishKeys(live)), dishKeys(live).join(","));
check("a live dish and a removed dish with the same name differ", uniq(dishKeys([{ id: "a1", name: "Twin" }, { id: null, name: "Twin" }])));
check("two removed dishes with the same name still differ", uniq(dishKeys([{ id: null, name: "Twin" }, { id: null, name: "Twin" }, { id: null, name: "Twin" }])), dishKeys([{ id: null, name: "Twin" }, { id: null, name: "Twin" }]).join(","));
check("a name that looks like a repeat ('x~2') cannot collide with one", uniq(dishKeys([{ id: null, name: "x" }, { id: null, name: "x" }, { id: null, name: "x~2" }])), dishKeys([{ id: null, name: "x" }, { id: null, name: "x" }, { id: null, name: "x~2" }]).join(","));
check("an id that looks like a name key cannot collide with one", uniq(dishKeys([{ id: "Twin", name: "Twin" }, { id: null, name: "Twin" }])));
const before = Object.fromEntries(live.map((d, i) => [d.id, dishKeys(live)[i]]));
const shuffled = [live[2], live[0], live[1]];
const after = Object.fromEntries(shuffled.map((d, i) => [d.id, dishKeys(shuffled)[i]]));
const sorted = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
check("a dish keeps its key when the ranking changes", sorted(before) === sorted(after), JSON.stringify([before, after]));
check("keys do not depend on the quantity or the position", dishKeys([{ id: "a1", name: "A" }])[0] === dishKeys([{ id: "z", name: "Z" }, { id: "a1", name: "A" }])[1]);

// ---- CSS ----
const css = read("app/globals.css");
const starting = [...css.matchAll(/@starting-style\s*\{([\s\S]*?\n {2}\})/g)].map((m) => m[1]);
check("exactly one @starting-style rule, and it applies only under main[data-sales-motion] (never on first load)", (css.match(/@starting-style\s*\{/g) ?? []).length === 1 && starting.length === 1 && /^\s*main\[data-sales-motion\] \.chart-rise \{\s*transform: translateY\(var\(--chart-h\)\);\s*\}/.test(starting[0]), JSON.stringify(starting));
check("the rise offsets only transform (no other property in @starting-style)", starting.every((b) => [...b.matchAll(/([a-z-]+):/g)].every((m) => m[1] === "transform")));
check("reduced motion removes every transition and animation (global !important rule)", /@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*::before,\s*::after \{\s*transition: none !important;\s*animation: none !important;/.test(css));
const selectors = [".chart-rise", ".chart-clip", ".chart-plot > i", ".chart-y > span", ".chart-peak-label", ".top-dish-bar i", ".kpi-ticks i::after", ".sales-range"];
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&");
for (const sel of selectors) {
  const blocks = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${esc(sel)}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]);
  const transitions = blocks.flatMap((b) => [...b.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1]));
  const props = transitions.flatMap((t) => t.split(",").map((x) => x.trim().split(/\s+/)[0]));
  check(`${sel}: found its rules`, blocks.length > 0);
  check(`${sel}: transitions only transform / opacity (found: ${props.join(", ") || "none"})`, props.every((p) => p === "transform" || p === "opacity"));
  check(`${sel}: no animation or will-change`, blocks.every((b) => !/animation:|will-change:/.test(b)));
}
const flag = read("components/stats/motion-flag.tsx");
check("the flag goes on <main> after two animation frames, and is removed on unmount (not on <html>)", /closest\("main"\)/.test(flag) && (flag.match(/requestAnimationFrame/g) ?? []).length === 2 && /removeAttribute\("data-sales-motion"\)/.test(flag) && !/documentElement/.test(flag.replace(/\/\/.*$/gm, "")));
check("tick, bar and fill motion lives in CSS variables the server sets (--r, --p, --i), not inline sizes", /--r\)/.test(css) && /--p\)/.test(css));

// ---- markup ----
const charts = read("app/[locale]/kitchen/[slug]/stats/charts.tsx");
const page = read("app/[locale]/kitchen/[slug]/stats/page.tsx");
check("bars, gridlines, axis labels and x labels are keyed by index (the sr-only table may keep its own keys)", /key=\{i\} className="chart-slot"/.test(charts) && (charts.match(/key=\{gi\}/g) ?? []).length === 2 && !/key=\{v\}/.test(charts) && /<span key=\{i\}>\{i % every === 0/.test(charts));
check("bars have no inline height or bottom", !/height:\s*pct|bottom:\s*(`|pct)/.test(charts));
check("a positive value shows at least 4 px, zero shows nothing (--min)", /"--min": b\.value > 0 \? "4px" : "0px"/.test(charts));
check("the bar group is keyed by the bar count (a count change makes every bar a new element)", /<Fragment key=\{bars\.length\}>/.test(charts));
check("Sales renders the flag inside its content (not around the Suspense fallback)", /<SalesMotionFlag \/>/.test(page) && page.indexOf("<SalesMotionFlag />") > page.indexOf("async function Stats"));
check("Top dishes are keyed by dishKeys and fill with a ratio variable, not a width", /key=\{topKeys\[i\]\}/.test(page) && !/inlineSize/.test(page) && /"--r":/.test(page));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
