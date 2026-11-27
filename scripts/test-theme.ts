// Theme and design-system checks (step 17c).
//   npx tsx scripts/test-theme.ts                       unit checks (contrast math, token parser, head script)
//   npx tsx scripts/with-server.ts scripts/test-theme.ts   + checks on the served landing HTML
import { readFileSync } from "node:fs";
import { backgrounds, contrast, over, parseColor, readMappings, readPalette, REQUIRED_TOKENS } from "./contrast-lib";
import { THEME_COLORS, THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "../lib/theme";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}
const hex = (v: string) => parseColor(v)!;

async function main() {
  console.log("-- contrast math --");
  check("black on white is 21:1", Math.abs(contrast(hex("#000000"), hex("#ffffff")) - 21) < 1e-9);
  check("same color is 1:1", Math.abs(contrast(hex("#e9a23b"), hex("#e9a23b")) - 1) < 1e-9);
  // Hand computation: 0x77 = 119 -> 119/255 = 0.46667 -> ((0.46667 + 0.055) / 1.055)^2.4 = 0.18447;
  // ratio = (1 + 0.05) / (0.18447 + 0.05) = 4.478.
  const mid = contrast(hex("#777777"), hex("#ffffff"));
  check("#777777 on white = 4.478:1 (hand-computed)", Math.abs(mid - 4.478) < 0.002, mid.toFixed(4));
  const half = over(parseColor("rgb(0 0 0 / 0.5)")!, hex("#ffffff"));
  check("alpha blend: 50% black over white = 127.5 per channel", half.r === 127.5 && half.g === 127.5 && half.b === 127.5);
  check("parser reads #rrggbb and rgb(r g b / a)", JSON.stringify(parseColor("rgb(233 162 59 / 0.42)")) === JSON.stringify({ r: 233, g: 162, b: 59, a: 0.42 }) && parseColor("#0f0e0c")?.b === 12);

  console.log("\n-- tokens in app/globals.css --");
  const css = readFileSync("app/globals.css", "utf8");
  const palette = readPalette(css);
  for (const theme of ["light", "dark"] as const) {
    const missing = REQUIRED_TOKENS.filter((t) => !palette[theme][t]);
    check(`all ${REQUIRED_TOKENS.length} required tokens parsed for ${theme}`, missing.length === 0, missing.join(", "));
  }
  const maps = readMappings(css);
  for (const [block, prefix] of [["light", "l"], ["dark", "d"], ["noJsDark", "d"]] as const) {
    const map = maps[block];
    const wrong = REQUIRED_TOKENS.filter((t) => map[t] !== `${prefix}-${t}`);
    check(`mapping block "${block}" maps every token to --${prefix}-<same name>`, wrong.length === 0, wrong.join(", "));
  }
  const valueOutsidePalette = /\n\[data-theme="dark"\]\s*\{[^}]*#[0-9a-f]{3,6}/i.test(css) || /:root,\s*\[data-theme="light"\]\s*\{[^}]*#[0-9a-f]{3,6}/i.test(css);
  check("mapping blocks contain no color values (single source of truth)", !valueOutsidePalette);
  check("Tailwind dark variant driven by data-theme", css.includes("@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));"));
  check("plain borders default to the hairline token", /::file-selector-button\s*\{\s*border-color: var\(--hairline\);/.test(css));
  check("fallbacks: no backdrop-filter, reduced transparency, forced colors, print, reduced motion",
    css.includes("@supports not ((backdrop-filter: blur(1px))") && css.includes("prefers-reduced-transparency: reduce") && css.includes("forced-colors: active") && css.includes("@media print") && css.includes("prefers-reduced-motion: reduce"));
  const motion = /--motion:\s*(\d+)ms/.exec(css);
  check("transitions at 150 ms or less", !!motion && Number(motion[1]) <= 150, motion?.[1]);
  check("viewport theme colors equal the page background tokens", THEME_COLORS.light === "#fbf4e8" && JSON.stringify(parseColor(THEME_COLORS.light)) === JSON.stringify(palette.light["bg-top"]) && JSON.stringify(parseColor(THEME_COLORS.dark)) === JSON.stringify(palette.dark["bg-bottom"]));
  check("worst-case backgrounds: 2 stops + 3 blobs x 2 stops = 8 per theme", backgrounds(palette.light).length === 8 && backgrounds(palette.dark).length === 8);

  console.log("\n-- head script --");
  check("under 1 KB", Buffer.byteLength(THEME_INIT_SCRIPT, "utf8") < 1024, `${Buffer.byteLength(THEME_INIT_SCRIPT)} bytes`);
  check("contains try/catch (storage may be blocked)", /try\{[\s\S]*\}catch\(e\)\{\}/.test(THEME_INIT_SCRIPT) && (THEME_INIT_SCRIPT.match(/catch\(e\)/g) ?? []).length >= 2);
  check(`reads the "${THEME_STORAGE_KEY}" key and follows prefers-color-scheme changes`, THEME_INIT_SCRIPT.includes(`"${THEME_STORAGE_KEY}"`) && THEME_INIT_SCRIPT.includes('addEventListener("change"'));
  check("no dependencies (plain DOM APIs only)", !/import|require\(/.test(THEME_INIT_SCRIPT));
  // Run it in a tiny fake DOM: stored "dark" wins; blocked storage falls back to the OS setting.
  const run = (stored: string | null | "throw", osDark: boolean) => {
    const attrs: Record<string, string> = {};
    const g = {
      document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } },
      matchMedia: () => ({ matches: osDark, addEventListener: () => {} }),
      localStorage: { getItem: () => { if (stored === "throw") throw new Error("blocked"); return stored; } },
    };
    new Function("document", "matchMedia", "localStorage", THEME_INIT_SCRIPT)(g.document, g.matchMedia, g.localStorage);
    return attrs["data-theme"];
  };
  check("script: stored dark -> dark (OS light)", run("dark", false) === "dark");
  check("script: stored light -> light (OS dark)", run("light", true) === "light");
  check("script: no choice -> follows the OS", run(null, true) === "dark" && run(null, false) === "light");
  check("script: blocked storage -> follows the OS, no exception", run("throw", true) === "dark");
  check("script: garbage value -> follows the OS", run("purple", false) === "light");

  const BASE = process.env.BASE_URL?.replace(/\/+$/, "");
  if (BASE) {
    console.log("\n-- served landing HTML --");
    for (const l of ["en", "fr", "ar"]) {
      const html = await (await fetch(`${BASE}/${l}`)).text();
      const head = /<head>([\s\S]*?)<\/head>/.exec(html)?.[1] ?? "";
      const scriptAt = html.indexOf(THEME_INIT_SCRIPT);
      check(`/${l}: the head script is inside <head>, before the body content`, head.includes(THEME_INIT_SCRIPT) && scriptAt > 0 && scriptAt < html.indexOf("<body"));
      check(`/${l}: data-theme is absent from the server HTML <html> tag`, !(/<html[^>]*>/.exec(html)?.[0] ?? "").includes("data-theme"));
      const metas = html.match(/<meta name="theme-color"[^>]*>/g) ?? [];
      const has = (scheme: string, color: string) => metas.some((m) => m.includes(`media="(prefers-color-scheme: ${scheme})"`) && m.includes(`content="${color}"`));
      check(`/${l}: theme-color meta pair with prefers-color-scheme media`, metas.length === 2 && has("light", THEME_COLORS.light) && has("dark", THEME_COLORS.dark));
      check(`/${l}: color-scheme meta "light dark"`, html.includes('<meta name="color-scheme" content="light dark"/>'));
      const sw = /<button[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? "";
      check(`/${l}: ONE theme switch (role=switch, aria-checked=false on the server, accessible name)`, (html.match(/role="switch"/g) ?? []).length === 1 && sw.includes('aria-checked="false"') && /aria-label="[^"]+"/.test(sw) && !/type="radio"/.test(html));
      check(`/${l}: page backdrop present, aria-hidden`, /<div class="page-backdrop" aria-hidden="true">/.test(html));
    }
  } else {
    console.log("\n(BASE_URL not set: served-HTML checks skipped; run through scripts/with-server.ts)");
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main();
