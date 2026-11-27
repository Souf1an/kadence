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
import { backgrounds, contrast, readPalette, stack, type RGBA, type Theme } from "./contrast-lib";

const palette = readPalette();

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

let failures = 0;
const rows: string[] = [];
for (const theme of ["light", "dark"] as Theme[]) {
  const p = palette[theme];
  const bgs = backgrounds(p);
  for (const pair of pairs) {
    const fg: RGBA | undefined = p[pair.fg];
    const missing = [pair.fg, ...pair.layers].filter((n) => !p[n]);
    if (!fg || missing.length) {
      failures++;
      rows.push(`FAIL  ${theme.padEnd(5)}  ${pair.fg} on ${pair.on}: missing token(s) ${missing.join(", ")}`);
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
    rows.push(`${ok ? "PASS" : "FAIL"}  ${theme.padEnd(5)}  ${pair.kind.padEnd(4)}  ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${pair.fg} on ${pair.on}  [worst: ${worst}]`);
  }
}
for (const r of rows) console.log(r);
console.log(`\n${rows.length - failures} of ${rows.length} pairs pass${failures ? `, ${failures} FAIL` : ""}.`);
process.exitCode = failures === 0 ? 0 : 1;
