// Shared by scripts/check-contrast.ts and scripts/test-theme.ts: parse the design tokens from
// app/globals.css (never duplicate values) and compute WCAG 2.x contrast ratios.
import { readFileSync } from "node:fs";

export type RGBA = { r: number; g: number; b: number; a: number };
export type Theme = "light" | "dark";

export function parseColor(value: string): RGBA | null {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(v);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+)\s*)?\)$/.exec(v);
  if (rgb) return { r: +rgb[1], g: +rgb[2], b: +rgb[3], a: rgb[4] === undefined ? 1 : +rgb[4] };
  return null;
}

// Raw palettes in app/globals.css: Tempo is --l-<name> / --d-<name>; warm mono (staff pages) is
// --wl-<name> / --wd-<name>. The warm switch block only holds var() mappings, which do not parse as colors.
export type PaletteSet = "tempo" | "warm";
export const PALETTE_SETS: PaletteSet[] = ["tempo", "warm"];
export function readPalette(css = readFileSync("app/globals.css", "utf8"), set: PaletteSet = "tempo"): Record<Theme, Record<string, RGBA>> {
  const out: Record<Theme, Record<string, RGBA>> = { light: {}, dark: {} };
  for (const m of css.matchAll(/--(w?)([ld])-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if ((m[1] === "w") !== (set === "warm")) continue;
    const color = parseColor(m[4]);
    if (color) out[m[2] === "l" ? "light" : "dark"][m[3]] = color;
  }
  return out;
}

// Customer glass (QR menu, cart, confirmation): --cl-<name> light, --cd-<name> dark.
export function readCustomerPalette(css = readFileSync("app/globals.css", "utf8")): Record<Theme, Record<string, RGBA>> {
  const out: Record<Theme, Record<string, RGBA>> = { light: {}, dark: {} };
  for (const m of css.matchAll(/--c([ld])-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const color = parseColor(m[3]);
    if (color) out[m[1] === "l" ? "light" : "dark"][m[2]] = color;
  }
  return out;
}

// The warm switch (:root:has([data-ui="warm"])): raw name -> the warm name it points to.
export function readWarmSwitch(css = readFileSync("app/globals.css", "utf8")): Record<string, string> {
  const body = /:root:has\(\[data-ui="warm"\]\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  return Object.fromEntries([...body.matchAll(/--([ld]-[a-z0-9-]+)\s*:\s*var\(--(w[ld]-[a-z0-9-]+)\)/g)].map((m) => [m[1], m[2]]));
}

// The three mapping blocks (light, dark, no-JS dark): token -> raw name, to prove they are complete.
export function readMappings(css = readFileSync("app/globals.css", "utf8")) {
  const block = (re: RegExp) => {
    const body = re.exec(css)?.[1] ?? "";
    return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+)\s*:\s*var\(--([ld])-([a-z0-9-]+)\)/g)].map((m) => [m[1], `${m[2]}-${m[3]}`]));
  };
  return {
    light: block(/:root,\s*\[data-theme="light"\]\s*\{([^}]*)\}/),
    dark: block(/\n\[data-theme="dark"\]\s*\{([^}]*)\}/),
    noJsDark: block(/:root:not\(\[data-theme\]\)\s*\{([^}]*)\}/),
  };
}

// Alpha compositing in gamma-encoded sRGB (what browsers do for normal blending): out = fg*a + bg*(1-a).
export function over(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

export function stack(layers: RGBA[], base: RGBA): RGBA {
  return layers.reduce((acc, layer) => over(layer, acc), base);
}

// WCAG 2.x relative luminance and contrast ratio.
function channel(c: number) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
export function luminance(c: RGBA): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}
export function contrast(a: RGBA, b: RGBA): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const REQUIRED_TOKENS = [
  "bg-top", "bg-bottom", "blob-1", "blob-2", "blob-3", "glass-1", "glass-2", "surface", "surface-solid", "field",
  "hairline", "highlight", "shadow-color", "ink", "muted", "placeholder", "link", "accent", "accent-hover", "on-accent",
  "secondary", "selected", "on-selected", "input-border", "focus", "success", "warning", "danger", "info",
  "success-bg", "warning-bg", "danger-bg", "info-bg", "scrim", "disabled-bg", "disabled-ink",
  "status-new-bg", "status-new-ink", "status-prep-bg", "status-prep-ink", "status-ready-bg", "status-ready-ink",
  // Added for warm mono (Dec 7); both palettes define them.
  "panel", "sunk", "accent-ink", "accent-soft", "off-tint", "status-served-bg", "status-served-ink",
  "up-bg", "up-ink", "down-bg", "down-ink", "chart-bar", "chart-edge", "chart-peak",
];

// Worst-case page backgrounds behind a surface: both gradient stops, and each blob at full strength
// (its alpha at the blob's center) over each stop. The real blobs fade out, so this is pessimistic.
export function backgrounds(p: Record<string, RGBA>): { name: string; color: RGBA }[] {
  const stops = [
    { name: "bg-top", color: p["bg-top"] },
    { name: "bg-bottom", color: p["bg-bottom"] },
  ];
  const out = [...stops];
  for (const blob of ["blob-1", "blob-2", "blob-3"]) {
    for (const s of stops) out.push({ name: `${blob}/${s.name}`, color: over(p[blob], s.color) });
  }
  return out;
}
