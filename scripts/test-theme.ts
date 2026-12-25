// Theme and design-system checks (step 17c). The theme control is ONE two-state light/dark switch that
// follows the device (prefers-color-scheme) until the visitor flips it; the flip stores "light" or "dark".
//   npx tsx scripts/test-theme.ts                       unit checks (contrast math, token parser, head script)
//   npx tsx scripts/with-server.ts scripts/test-theme.ts   + checks on the served landing HTML
import { readFileSync } from "node:fs";
import { backgrounds, contrast, over, parseColor, readCustomerPalette, readMappings, readPalette, readWarmSwitch, REQUIRED_TOKENS } from "./contrast-lib";
import { GLASS_INIT_SCRIPT, looksLowEnd, probeFailed } from "../lib/glass";
import { glassAllowed, LANDING_GLASS_SCRIPT, refractAllowed, type GlassPrefs } from "../lib/landing-glass";
import { currentTheme, THEME_COLORS, THEME_INIT_SCRIPT, THEME_STORAGE_KEY, themeFor } from "../lib/theme";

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
  // Warm mono (staff pages): a complete second palette, and a switch that re-points every raw name.
  const warm = readPalette(css, "warm");
  for (const theme of ["light", "dark"] as const) {
    const missing = Object.keys(palette[theme]).filter((n) => !warm[theme][n]);
    check(`warm palette has a value for every raw ${theme} name`, missing.length === 0, missing.join(", "));
  }
  const sw = readWarmSwitch(css);
  const raw = [...Object.keys(palette.light).map((n) => `l-${n}`), ...Object.keys(palette.dark).map((n) => `d-${n}`)];
  const unswitched = raw.filter((n) => sw[n] !== `w${n}`);
  check("warm switch re-points every raw name to --w<same name>", unswitched.length === 0, unswitched.join(", "));
  check("warm switch holds no color values", !/:root:has\(\[data-ui="warm"\]\)\s*\{[^}]*#[0-9a-f]{3,6}/i.test(css));
  const staffLayout = readFileSync("app/[locale]/kitchen/[slug]/layout.tsx", "utf8");
  check('the staff layout renders data-ui="warm" with the Plex font variables',
    staffLayout.includes('data-ui="warm"') && staffLayout.includes("plexSans.variable") && staffLayout.includes("plexMono.variable"));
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
  check("viewport theme colors equal the page background tokens", THEME_COLORS.light === "#e9ebed" && JSON.stringify(parseColor(THEME_COLORS.light)) === JSON.stringify(palette.light["bg-top"]) && JSON.stringify(parseColor(THEME_COLORS.dark)) === JSON.stringify(palette.dark["bg-bottom"]));
  check("worst-case backgrounds: 2 stops + 3 blobs x 2 stops = 8 per theme", backgrounds(palette.light).length === 8 && backgrounds(palette.dark).length === 8);

  // Customer glass: tokens, mappings and the low-end rule.
  const cust = readCustomerPalette(css);
  check("customer palette: the same names in light and dark", Object.keys(cust.light).sort().join() === Object.keys(cust.dark).sort().join() && Object.keys(cust.light).length >= 16);
  const surfaceBlocks = [...css.matchAll(/(?:\[data-theme="dark"\] |:root:not\(\[data-theme\]\) )?\[data-surface="customer"\] \{([^}]*--cg-base[^}]*)\}/g)].map((m) => m[1].replace(/--c[ld]-/g, "--c?-").replace(/\s+/g, "").replace("color:var(--ink);", ""));
  check("customer mappings: light, dark and no-JS dark map the same tokens", surfaceBlocks.length === 3 && new Set(surfaceBlocks).size === 1, String(surfaceBlocks.length));
  check('the customer layout renders data-ui="warm" data-surface="customer"', readFileSync("app/[locale]/r/layout.tsx", "utf8").includes('data-ui="warm" data-surface="customer"'));
  check("solid fallback: low-end flag, reduced transparency or motion, no backdrop-filter",
    css.includes('[data-glass="off"] :is(.cg-glass, .cg-section)') && css.includes("@media (prefers-reduced-transparency: reduce), (prefers-reduced-motion: reduce)"));
  const devices: object[] = [{}, { deviceMemory: 2 }, { deviceMemory: 4 }, { hardwareConcurrency: 4 }, { hardwareConcurrency: 8 }, { connection: { saveData: true } }, { deviceMemory: 8, hardwareConcurrency: 8, connection: { saveData: false } }];
  const glassScript = (device: object) => {
    let off = false;
    new Function("navigator", "sessionStorage", "document", GLASS_INIT_SCRIPT)(device, { getItem: () => null }, { documentElement: { setAttribute: () => (off = true) } });
    return off;
  };
  check("glass head script and looksLowEnd() agree on every device case", devices.every((d) => glassScript(d) === looksLowEnd(d)));
  check("low-end thresholds: 2 GB, 4 threads, Save-Data", devices.map((d) => looksLowEnd(d)).join() === "false,true,false,true,false,true,false");
  // Landing glass (Dec 11; rule narrowed Dec 13: only reduced transparency or no blur turn it off): the inline script and glassAllowed() agree on every preference x device case; the
  // wrapper is the script's parent element, and the server default is "off".
  const landingScript = (prefs: GlassPrefs, device: object) => {
    let value = "";
    let refract = "";
    const wrapper = { setAttribute: (k: string, v: string) => (k === "data-glass" ? (value = v) : (refract = v)) };
    const media: Record<string, boolean> = { "(prefers-reduced-transparency: reduce)": prefs.reducedTransparency };
    new Function("navigator", "document", "matchMedia", "CSS", LANDING_GLASS_SCRIPT)(
      device,
      { currentScript: { parentElement: wrapper } },
      (q: string) => ({ matches: !!media[q] }),
      { supports: () => prefs.backdropFilter },
    );
    return value + (refract ? "+refract" : "");
  };
  const prefCases: GlassPrefs[] = [];
  for (const reducedTransparency of [false, true]) for (const backdropFilter of [false, true]) prefCases.push({ reducedTransparency, backdropFilter });
  const chromium = { userAgentData: { brands: [{ brand: "Chromium" }, { brand: "Google Chrome" }] } };
  const landingDevices = [...devices, chromium, { ...chromium, deviceMemory: 2 }, { userAgentData: { brands: [{ brand: "Firefox" }] } }];
  const landingCases = prefCases.flatMap((p) => landingDevices.map((d) => [p, d] as const));
  check("landing glass script and glassAllowed() agree on every preference and device case",
    landingCases.every(([p, d]) => landingScript(p, d) === (glassAllowed(p) ? "on" : "off") + (refractAllowed(glassAllowed(p), d) ? "+refract" : "")), String(landingCases.length));
  check("refraction: Chromium with glass on only", refractAllowed(true, chromium) && !refractAllowed(false, chromium) && !refractAllowed(true, {}));
  check("landing glass is on unless reduced transparency or no blur support, on every device (low-end, Save-Data, 4 cores included)",
    landingCases.every(([p, d]) => (landingScript(p, d).startsWith("on")) === (!p.reducedTransparency && p.backdropFilter)) &&
    glassAllowed({ reducedTransparency: false, backdropFilter: true }) && !glassAllowed({ reducedTransparency: true, backdropFilter: true }) && !glassAllowed({ reducedTransparency: false, backdropFilter: false }));
  const landingPage = readFileSync("app/[locale]/page.tsx", "utf8");
  check('landing wrapper: server default data-glass="off", inline script, client fallback',
    landingPage.includes('data-glass="off"') && landingPage.includes("<InlineScript html={LANDING_GLASS_SCRIPT} />") && landingPage.includes('<LandingGlass targetId="landing" />'));
  check("scroll probe: more than a quarter of frames over 32 ms", !probeFailed([...Array(45).fill(16), ...Array(15).fill(40)]) && probeFailed([...Array(44).fill(16), ...Array(16).fill(40)]));


  console.log("\n-- head script --");
  check("under 1 KB", Buffer.byteLength(THEME_INIT_SCRIPT, "utf8") < 1024, `${Buffer.byteLength(THEME_INIT_SCRIPT)} bytes`);
  check("contains try/catch (storage may be blocked)", /try\{[\s\S]*\}catch\(e\)\{\}/.test(THEME_INIT_SCRIPT) && (THEME_INIT_SCRIPT.match(/catch\(e\)/g) ?? []).length >= 2);
  check(`reads the "${THEME_STORAGE_KEY}" key and follows prefers-color-scheme changes`, THEME_INIT_SCRIPT.includes(`"${THEME_STORAGE_KEY}"`) && THEME_INIT_SCRIPT.includes('addEventListener("change"'));
  check("no dependencies (plain DOM APIs only)", !/import|require\(/.test(THEME_INIT_SCRIPT));
  // components/inline-script.tsx: executable on the server, inert on the client (no React dev warning).
  const inline = readFileSync("components/inline-script.tsx", "utf8");
  check("InlineScript is a client component: text/javascript on the server, text/plain on the client, suppressHydrationWarning",
    inline.startsWith('"use client";') && inline.includes('type={typeof window === "undefined" ? "text/javascript" : "text/plain"}') && inline.includes("suppressHydrationWarning"));
  const layout = readFileSync("app/[locale]/layout.tsx", "utf8");
  check("the root layout renders the theme script through InlineScript (no raw <script>) and mounts ThemeSync",
    layout.includes("<InlineScript html={THEME_INIT_SCRIPT} />") && !/<script\b/.test(layout) && layout.includes("<ThemeSync locale={locale} />") && layout.includes("suppressHydrationWarning"));
  const sync = readFileSync("components/theme-sync.tsx", "utf8");
  check("ThemeSync re-applies data-theme in useLayoutEffect (before paint), keyed on the locale",
    sync.includes("useLayoutEffect(") && sync.includes("const theme = currentTheme();") && sync.includes('setAttribute("data-theme", theme)') && sync.includes("}, [locale]);"));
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

  console.log("\n-- theme rule shared by the head script, ThemeSync and the switch (lib/theme.ts themeFor) --");
  check("stored explicit choice wins over the device (dark stored, light device)", themeFor("dark", false) === "dark");
  check("stored explicit choice wins over the device (light stored, dark device)", themeFor("light", true) === "light");
  check("nothing stored + device dark -> dark", themeFor(null, true) === "dark");
  check("nothing stored + device light -> light", themeFor(null, false) === "light");
  check("garbage stored -> follows the device", themeFor("purple", true) === "dark" && themeFor("", false) === "light");
  // The inline head script and themeFor() must agree on EVERY combination.
  const cases: [string | null, boolean][] = [];
  for (const stored of ["dark", "light", null, "purple", ""]) for (const dev of [true, false]) cases.push([stored, dev]);
  const disagree = cases.filter(([stored, dev]) => run(stored, dev) !== themeFor(stored, dev));
  check(`head script and themeFor() agree on all ${cases.length} stored x device combinations`, disagree.length === 0, JSON.stringify(disagree));
  // currentTheme() (used by ThemeSync) with stubbed browser globals.
  const g = globalThis as unknown as { window?: unknown };
  const withBrowser = (stored: string | null | "throw", deviceDark: boolean) => {
    const saved = g.window;
    g.window = {
      localStorage: { getItem: () => { if (stored === "throw") throw new Error("blocked"); return stored; } },
      matchMedia: () => ({ matches: deviceDark }),
    };
    try { return currentTheme(); } finally { g.window = saved; }
  };
  check("ThemeSync's currentTheme(): stored dark on a light device -> dark", withBrowser("dark", false) === "dark");
  check("ThemeSync's currentTheme(): nothing stored, device dark -> dark", withBrowser(null, true) === "dark");
  check("ThemeSync's currentTheme(): nothing stored, device light -> light", withBrowser(null, false) === "light");
  check("ThemeSync's currentTheme(): blocked storage -> follows the device", withBrowser("throw", true) === "dark");

  const BASE = process.env.BASE_URL?.replace(/\/+$/, "");
  if (BASE) {
    console.log("\n-- served landing HTML --");
    for (const l of ["en", "fr", "ar"]) {
      const html = await (await fetch(`${BASE}/${l}`)).text();
      const head = /<head>([\s\S]*?)<\/head>/.exec(html)?.[1] ?? "";
      const scriptAt = html.indexOf(THEME_INIT_SCRIPT);
      check(`/${l}: the head script is inside <head>, before the body content`, head.includes(THEME_INIT_SCRIPT) && scriptAt > 0 && scriptAt < html.indexOf("<body"));
      // The <script> element that carries it must be a SYNCHRONOUS, EXECUTABLE script in the server HTML:
      // type text/javascript (InlineScript's server value) or no type; no async, no defer, no src.
      const tag = [...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].find((m) => m[2] === THEME_INIT_SCRIPT)?.[1] ?? null;
      const type = tag === null ? null : /\btype="([^"]*)"/.exec(tag)?.[1] ?? "";
      check(`/${l}: theme script tag is synchronous and executable (type ${type === "" ? "none" : type})`,
        tag !== null && (type === "" || type === "text/javascript") && !/\b(async|defer|src)\b/.test(tag));
      check(`/${l}: data-theme is absent from the server HTML <html> tag`, !(/<html[^>]*>/.exec(html)?.[0] ?? "").includes("data-theme"));
      const metas = html.match(/<meta name="theme-color"[^>]*>/g) ?? [];
      const has = (scheme: string, color: string) => metas.some((m) => m.includes(`media="(prefers-color-scheme: ${scheme})"`) && m.includes(`content="${color}"`));
      check(`/${l}: theme-color meta pair with prefers-color-scheme media`, metas.length === 2 && has("light", THEME_COLORS.light) && has("dark", THEME_COLORS.dark));
      check(`/${l}: color-scheme meta "light dark"`, html.includes('<meta name="color-scheme" content="light dark"/>'));
      const sw = /<button[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? "";
      // Two copies of the one switch since the phone menu: the header's (computers) and the menu's (phones);
      // the CSS shows one at a time (test-landing-browser).
      const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
      check(`/${l}: the theme switch: one in the header, one in the phone menu (role=switch, aria-checked=false on the server, accessible name)`, switches.length === 2 && switches.every((s) => s.includes('aria-checked="false"') && /aria-label="[^"]+"/.test(s)) && sw === switches[0] && !/type="radio"/.test(html));
      check(`/${l}: page backdrop present, aria-hidden`, /<div class="page-backdrop" aria-hidden="true">/.test(html));
    }
  } else {
    console.log("\n(BASE_URL not set: served-HTML checks skipped; run through scripts/with-server.ts)");
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main();
