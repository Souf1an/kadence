// Fails on hard-coded colors in the files that use the design system (npm run check:styles).
// Colors must come from the tokens in app/globals.css (classes such as .btn, .surface, text-muted,
// bg-surface-solid, border-hairline). Flagged:
//   - Tailwind palette colors: bg-black, text-white, bg-white, text-gray-500, border-red-300,
//     divide-slate-200, ring-amber-500, fill-gray-800, from-teal-100, bg-black/50 ... (any variant prefix)
//   - arbitrary color values: bg-[#fff], text-[rgb(...)], border-[hsl(...)]
//   - inline color styles: style={{ color: ... }} / background / borderColor / fill
//   - hex colors in JSX attributes (fill="#000"), except the allow-list below
// Phase 1 checked only the restyled files; Phase 2 (below) checks every .tsx file in app/ and components/.
import { readdirSync, readFileSync } from "node:fs";

// Phase 2 (step 17c): EVERY .tsx file under app/ and components/ (generated code excluded).
function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) return p.includes("generated") ? [] : listFiles(p);
    return e.name.endsWith(".tsx") ? [p] : [];
  });
}
export const FILES = [...listFiles("app"), ...listFiles("components")].sort();

// QR codes are ALWAYS explicit black modules on solid white (never tokens), in both themes.
export const ALLOW: { file: string; text: string; why: string }[] = [
  { file: "app/[locale]/page.tsx", text: 'fill="#fff"', why: "QR background" },
  { file: "app/[locale]/page.tsx", text: 'fill="#000"', why: "QR modules" },
  { file: "app/[locale]/page.tsx", text: "bg-[#ffffff]", why: "QR card: solid white quiet zone" },
  { file: "app/[locale]/kitchen/[slug]/tables/print/page.tsx", text: 'fill="#fff"', why: "QR background (print)" },
  { file: "app/[locale]/kitchen/[slug]/tables/print/page.tsx", text: 'fill="#000"', why: "QR modules (print)" },
];

const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const PROPS = "bg|text|border(?:-[trblxyse])?|divide|ring|ring-offset|outline|from|via|to|fill|stroke|decoration|shadow|placeholder|accent|caret";
export const RULES: { name: string; re: RegExp }[] = [
  { name: "palette color utility", re: new RegExp(`(?<![\\w-])(?:${PROPS})-(?:black|white|(?:${PALETTE})-\\d{2,3})(?:\\/\\d+)?(?![\\w-])`, "g") },
  { name: "arbitrary color value", re: /(?<![\w-])(?:[a-z-]+)-\[(?:#|rgb|hsl|oklch|color-mix)[^\]]*\]/g },
  { name: "inline color style", re: /style=\{\{[^}]*\b(?:color|background|backgroundColor|borderColor|fill|stroke)\s*:/g },
  { name: "hex color attribute", re: /\b(?!href)[a-zA-Z-]+="#[0-9a-fA-F]{3,8}"/g },
];

export function scan(file: string, source: string) {
  const allowed = ALLOW.filter((a) => a.file === file).map((a) => a.text);
  const hits: { line: number; rule: string; text: string }[] = [];
  source.split(/\r?\n/).forEach((line, i) => {
    for (const rule of RULES) {
      for (const m of line.matchAll(rule.re)) {
        if (allowed.some((a) => m[0].includes(a) || a.includes(m[0]))) continue;
        hits.push({ line: i + 1, rule: rule.name, text: m[0] });
      }
    }
  });
  return hits;
}

function main() {
  let total = 0;
  for (const file of FILES) {
    const hits = scan(file, readFileSync(file, "utf8"));
    total += hits.length;
    for (const h of hits) console.log(`FAIL  ${file}:${h.line}  ${h.rule}: ${h.text}`);
    if (hits.length === 0) console.log(`PASS  ${file}`);
  }
  console.log(total === 0 ? `\nNo hard-coded colors in ${FILES.length} files (allow-list: ${ALLOW.length} QR entries).` : `\n${total} hard-coded color(s).`);
  process.exitCode = total === 0 ? 0 : 1;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/check-styles.ts")) main();
