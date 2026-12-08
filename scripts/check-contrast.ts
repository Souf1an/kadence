// WCAG 2.x contrast check of the design tokens in app/globals.css, both themes (npm run check:contrast).
//
// Method: every surface is a STACK of translucent layers alpha-composited (gamma-encoded sRGB, as
// browsers blend) over the WORST-CASE page background: each gradient stop and each blob at its
// full center alpha over each stop. For each pair the MINIMUM ratio over all those backgrounds is
// reported. Nested surfaces (a field, a dense surface or a badge inside a glass card or dialog) are
// separate stacks. Not modeled: backdrop-filter's blur (it only averages the background, so it cannot
// go beyond the extremes used here) and saturate(1.15) (it can push a blob color slightly further:
// the margins below are why that is acceptable; see HANDOFF 9i).
//
// Thresholds: normal text 4.5:1, non-text UI (field borders, focus ring, toggle state) 3:1.
// Exit code 1 if any pair fails. Prints the full table.
// Both palettes are measured: Tempo (public and customer pages) and warm mono (staff pages, data-ui="warm").
import { backgrounds, contrast, PALETTE_SETS, readCustomerPalette, readPalette, stack, type RGBA, type Theme } from "./contrast-lib";

type Pair = { kind: "text" | "ui"; fg: string; on: string; layers: string[] };

const STACKS: Record<string, string[]> = {
  page: [],
  "glass-1": ["glass-1"],
  "glass-2 (dialog)": ["glass-2"],
  surface: ["surface"],
  "surface-solid": ["surface-solid"],
  "dialog over scrim": ["scrim", "glass-2"],
  "surface in glass-1": ["glass-1", "surface"],
  "surface in dialog": ["glass-2", "surface"],
  "field on page": ["field"],
  "field in glass-1": ["glass-1", "field"],
  "field in dialog": ["glass-2", "field"],
  panel: ["panel"],
  sunk: ["sunk"],
  "surface in panel": ["panel", "surface"],
  "off-tint": ["off-tint"],
};

const pairs: Pair[] = [];
const text = (fg: string, ...on: string[]) => on.forEach((o) => pairs.push({ kind: "text", fg, on: o, layers: STACKS[o] }));
const ui = (fg: string, ...on: string[]) => on.forEach((o) => pairs.push({ kind: "ui", fg, on: o, layers: STACKS[o] }));
const surfaces = ["page", "glass-1", "glass-2 (dialog)", "surface", "surface-solid", "dialog over scrim", "surface in glass-1", "surface in dialog"];
const fields = ["field on page", "field in glass-1", "field in dialog"];

for (const t of ["ink", "muted", "link", "secondary"]) text(t, ...surfaces);
text("ink", ...fields);
text("placeholder", ...fields);
for (const s of ["success", "warning", "danger", "info"]) {
  text(s, "glass-1", "glass-2 (dialog)", "surface", "surface in glass-1", "surface in dialog");
  // Badges and alerts: the tinted background on its parent.
  for (const parent of ["page", "glass-1", "glass-2 (dialog)", "surface", "surface-solid", "surface in glass-1", "surface in dialog"]) {
    pairs.push({ kind: "text", fg: s, on: `${s}-bg on ${parent}`, layers: [...STACKS[parent], `${s}-bg`] });
    // Body text (ink) inside a tinted alert, e.g. the demo rules box (alert-info with text-ink).
    pairs.push({ kind: "text", fg: "ink", on: `${s}-bg on ${parent}`, layers: [...STACKS[parent], `${s}-bg`] });
  }
}
// Buttons and the toggle (opaque fills).
pairs.push({ kind: "text", fg: "on-accent", on: "accent (primary button)", layers: ["accent"] });
pairs.push({ kind: "text", fg: "on-accent", on: "accent-hover", layers: ["accent-hover"] });
pairs.push({ kind: "text", fg: "on-selected", on: "selected segment", layers: ["selected"] });
// Disabled buttons: desaturated but LEGIBLE (we hold the label to 4.5:1 even though WCAG exempts
// disabled controls), and the dashed border still visible against the card or dialog.
pairs.push({ kind: "text", fg: "disabled-ink", on: "disabled button", layers: ["disabled-bg"] });
// Kitchen status badges (column headers on the page; order cards on the dense surface, on glass in the header).
for (const parent of ["page", "surface", "surface in glass-1", "glass-1"]) {
  pairs.push({ kind: "text", fg: "status-new-ink", on: `status New on ${parent}`, layers: [...STACKS[parent], "status-new-bg"] });
  pairs.push({ kind: "text", fg: "status-prep-ink", on: `status Preparing on ${parent}`, layers: [...STACKS[parent], "status-prep-bg"] });
  pairs.push({ kind: "text", fg: "status-ready-ink", on: `status Ready on ${parent}`, layers: [...STACKS[parent], "status-ready-bg"] });
}
ui("input-border", "glass-1", "glass-2 (dialog)");
text("ink", "field in glass-1"); // secondary button = field fill
// Non-text UI.
ui("input-border", ...fields, "glass-1", "glass-2 (dialog)", "surface", "surface in dialog");
ui("focus", "page", "glass-1", "glass-2 (dialog)", "surface", "surface in glass-1", "surface in dialog", ...fields);
pairs.push({ kind: "ui", fg: "selected", on: "segmented track (field in glass-1)", layers: ["glass-1", "field"] });
pairs.push({ kind: "ui", fg: "selected", on: "segmented track (field on page)", layers: ["field"] });
ui("danger", "glass-1", "surface"); // danger button border
// Added for warm mono (Dec 7): side panel, sunk rows, off-tempo tint, accent as text, tempo fill, pills, chart.
text("ink", "panel", "sunk", "surface in panel", "off-tint");
text("muted", "panel", "sunk", "surface in panel", "off-tint");
text("accent-ink", "page", "surface", "panel", "surface in panel", "off-tint");
ui("accent", "page", "surface", "panel", "off-tint"); // filled buttons, off-tempo border, current-page tick
ui("accent-ink", "surface", "off-tint"); // reached tempo ticks, drifting edge
ui("input-border", "panel", "sunk", "off-tint");
ui("focus", "panel", "off-tint");
pairs.push({ kind: "text", fg: "on-tempo", on: "tempo (off-tempo pill)", layers: ["tempo"] });
for (const [ink, bg] of [["status-served-ink", "status-served-bg"], ["up-ink", "up-bg"], ["down-ink", "down-bg"], ["accent-ink", "accent-soft"], ["ink", "accent-soft"]]) {
  for (const parent of ["page", "surface", "surface in panel"]) pairs.push({ kind: "text", fg: ink, on: `${bg} on ${parent}`, layers: [...STACKS[parent], bg] });
}
ui("chart-edge", "surface"); // chart bar outline (the soft fill is decoration)
ui("chart-peak", "surface"); // busiest-hour bar

let failures = 0;
const rows: string[] = [];
for (const set of PALETTE_SETS) for (const theme of ["light", "dark"] as Theme[]) {
  const p = readPalette(undefined, set)[theme];
  const bgs = backgrounds(p);
  for (const pair of pairs) {
    const fg: RGBA | undefined = p[pair.fg];
    const missing = [pair.fg, ...pair.layers].filter((n) => !p[n]);
    if (!fg || missing.length) {
      failures++;
      rows.push(`FAIL  ${set.padEnd(5)} ${theme.padEnd(5)}  ${pair.fg} on ${pair.on}: missing token(s) ${missing.join(", ")}`);
      continue;
    }
    let min = Infinity;
    let worst = "";
    for (const bg of bgs) {
      const surface = stack(pair.layers.map((l) => p[l]), bg.color);
      const ratio = contrast(fg, surface);
      if (ratio < min) {
        min = ratio;
        worst = bg.name;
      }
    }
    const need = pair.kind === "text" ? 4.5 : 3;
    const ok = min >= need;
    if (!ok) failures++;
    rows.push(`${ok ? "PASS" : "FAIL"}  ${set.padEnd(5)} ${theme.padEnd(5)}  ${pair.kind.padEnd(4)}  ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${pair.fg} on ${pair.on}  [worst: ${worst}]`);
  }
}
// Customer glass (the method of the approved mockup, kadence-handoff/ui-directions/customer-glass/contrast.mjs):
// no credit for blur. Backdrop = the base wash over any photo pixel, bounded by black and white (or the plain
// base). Section glass has only the backdrop behind it; panel glass (header, category bar, cart bar, sheets)
// also has menu content and dish photos scrolling under it. The solid fallback is the same colour at alpha 1.
const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
for (const theme of ["light", "dark"] as Theme[]) {
  const p = readCustomerPalette()[theme];
  const back = [stack([p.wash], BLACK), stack([p.wash], WHITE), p.base];
  const content = [p.ink, p.primary, p["on-primary"], p.muted, p.hair, p.glass, BLACK, WHITE];
  const panels: [string, RGBA[]][] = [
    ["customer section glass", back.map((b) => stack([p["glass-section"]], b))],
    ["customer panel glass", [...back, ...content].map((b) => stack([p["glass-panel"]], b))],
    ["customer panel glass over scrim", [...back, ...content].map((b) => stack([p.scrim, p["glass-panel"]], b))],
    ["customer solid fallback", [p.glass]],
  ];
  const add = (kind: "text" | "ui", fg: string, on: string, behind: RGBA[]) => {
    const min = Math.min(...behind.map((c) => contrast(p[fg], c)));
    const need = kind === "text" ? 4.5 : 3;
    if (min < need) failures++;
    rows.push(`${min >= need ? "PASS" : "FAIL"}  cust  ${theme.padEnd(5)}  ${kind.padEnd(4)}  ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${fg} on ${on}`);
  };
  for (const [name, behind] of panels) {
    for (const fg of ["ink", "muted", "danger"]) add("text", fg, name, behind);
    for (const fg of ["line", "primary", "ink"]) add("ui", fg, name, behind);
  }
  add("text", "on-primary", "customer primary fill", [p.primary]);
  add("text", "on-primary", "customer primary hover", [p["primary-hover"]]);
}

for (const r of rows) console.log(r);
console.log(`\n${rows.length - failures} of ${rows.length} pairs pass${failures ? `, ${failures} FAIL` : ""}.`);
process.exitCode = failures === 0 ? 0 : 1;
