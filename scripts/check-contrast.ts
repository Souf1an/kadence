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
import { readFileSync } from "node:fs";
import { backgrounds, contrast, PALETTE_SETS, parseColor, readCustomerPalette, readPalette, stack, type RGBA, type Theme } from "./contrast-lib";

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
// Added for the landing page (Dec 11): the word "Kadence" in running text, both palettes.
text("kadence", ...surfaces, "panel", "surface in panel");

let failures = 0;
const rows: string[] = [];
const infos: string[] = []; // reported, not counted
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

// Landing page (Dec 11; approved mockup kadence-handoff/ui-directions/landing/contrast.mjs and measure.mjs). Text on a
// photo sits on the --land-scrim at a fixed opacity; no credit for the photo: it is bounded by pure white (the worst
// case for light text) and black. The burgundy "Kadence" on photos appears only in large headings (3:1, WCAG large
// text: 24 px, or 18.66 px bold), over the interlude scrim or the header glass. Selection: white on burgundy.
{
  const css = readFileSync("app/globals.css", "utf8");
  const v = (name: string) => {
    const m = new RegExp(`--land-${name}\\s*:\\s*([^;]+);`).exec(css);
    if (!m) throw new Error(`missing --land-${name}`);
    return m[1].trim();
  };
  const col = (name: string) => parseColor(v(name)) as RGBA;
  const scrim = col("scrim");
  const over = (alpha: number) => [WHITE, BLACK].map((b) => stack([{ ...scrim, a: alpha }], b));
  const add = (kind: "text" | "large" | "ui", fg: string, on: string, behind: RGBA[]) => {
    const min = Math.min(...behind.map((c) => contrast(col(fg), c)));
    const need = kind === "text" ? 4.5 : 3;
    if (min < need) failures++;
    rows.push(`${min >= need ? "PASS" : "FAIL"}  land  both   ${kind.padEnd(5)} ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${fg} on ${on}`);
  };
  const textScrim = over(Number(v("scrim-text")));
  const header = over(Number(v("scrim-header")));
  const interlude = over(Number(v("scrim-interlude")));
  const glass = over(Number(v("photo-glass")));
  add("text", "photo-ink", "text scrim over photo (hero, interlude lines)", textScrim);
  add("text", "photo-muted", "text scrim over photo (hero lead, small text)", textScrim);
  add("text", "photo-ink", "header scrim over photo (brand, language, theme, badge)", header);
  add("text", "photo-muted", "header scrim over photo (clock)", header);
  add("ui", "photo-ink", "text scrim over photo (secondary button border)", textScrim);
  add("large", "photo-kadence", "interlude scrim over photo (large heading)", interlude);
  add("large", "photo-kadence", "photo glass (large heading)", glass);
  add("text", "photo-ink", "photo glass (header, badge, Talk to us)", glass);
  add("text", "photo-muted", "photo glass (clock)", glass);
  add("ui", "photo-muted", "photo glass (control borders)", glass);
  add("text", "photo-on-accent", "photo accent fill (Try the live demo)", [col("photo-accent")]);
  // Information only, not counted (as in the mockup): the accent fill against the darkened photo. Its white label
  // identifies the button; WCAG 1.4.11 does not require the fill itself to contrast.
  const info = Math.min(...textScrim.map((c) => contrast(col("photo-accent"), c)));
  infos.push(`INFO  land  both   ui    ${info.toFixed(2).padStart(5)}:1  (not counted)  photo-accent fill on text scrim over photo`);
  add("text", "selection-ink", "selection", [col("selection-bg")]);
  // WhatsApp button (round 3, Dec 13): near-black label and glyph on WhatsApp green #25D366, both themes (white on it fails).
  for (const [fill, name] of [["#25d366", "rest"], ["#1fbd5a", "hover"]] as const) {
    const r = contrast(parseColor("#07210f") as RGBA, parseColor(fill) as RGBA);
    if (r < 4.5) failures++;
    rows.push(`${r >= 4.5 ? "PASS" : "FAIL"}  land  both   text  ${r.toFixed(2).padStart(5)}:1  (need 4.5)  #07210f label and glyph on WhatsApp button (${fill}, ${name})`);
  }
  if (!/\.l-btn-wa \{\s*background: #25d366;\s*color: #07210f;/.test(css)) { failures++; rows.push("FAIL  land  both   text  (css)  WhatsApp button colours changed: update this check"); }
  // Landing glass in the theme, light = surface at .86, dark = panel at .82 (globals.css "Landing slice 2"). Warm palette.
  // Header, dock and language list past the hero: anything can scroll under them, bounded by black and white; their
  // text is ink or muted, their control borders muted. The hero ticket sits on the hero photo under at least the
  // 0.55 scrim (desktop; 0.78 on phones), so its bound is that scrim over white, and black; its tint is the theme's, as the header and the mockup's ticket (round 3).
  const warm = readPalette(css, "warm");
  const mid = stack([{ ...scrim, a: 0.55 }], WHITE);
  for (const [theme, tint, a] of [["light", "surface", 0.86], ["dark", "panel", 0.82]] as const) {
    const p = warm[theme];
    const addW = (kind: "text" | "ui", fg: string, on: string, under: RGBA[]) => {
      const behind = under.map((b) => stack([{ ...p[tint], a }], b));
      const min = Math.min(...behind.map((c) => contrast(p[fg], c)));
      const need = kind === "text" ? 4.5 : 3;
      if (min < need) failures++;
      rows.push(`${min >= need ? "PASS" : "FAIL"}  land  ${theme.padEnd(5)}  ${kind.padEnd(5)} ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${fg} on ${on}`);
    };
    for (const fg of ["ink", "muted"]) addW("text", fg, `header glass (${tint} ${a})`, [WHITE, BLACK]);
    addW("ui", "muted", `header glass (${tint} ${a}): control borders`, [WHITE, BLACK]);
    const ta = a; // the ticket is the mockup's glass exactly (globals.css .l-ticket): the theme tint
    const ticket = (kind: "text" | "ui", fg: string, what: string) => {
      const behind = [mid, BLACK].map((b) => stack([{ ...p[tint], a: ta }], b));
      const min = Math.min(...behind.map((c) => contrast(p[fg], c)));
      const need = kind === "text" ? 4.5 : 3;
      // Owner, round 3: the ticket keeps the mockup's look. A pair under its need is reported as MOCKUP (counted as a
      // finding, not a failure) with the smallest tint alpha that passes, until the owner decides.
      if (min < need) {
        let alpha = ta;
        while (alpha < 1 && Math.min(...[mid, BLACK].map((b) => contrast(p[fg], stack([{ ...p[tint], a: alpha }], b)))) < need) alpha = Math.round((alpha + 0.01) * 100) / 100;
        infos.push(`MOCKUP  land  ${theme.padEnd(5)}  ${kind.padEnd(5)} ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${fg} on hero ticket glass (${tint} ${ta}): ${what}. Smallest change: tint ${alpha}`);
        return;
      }
      rows.push(`PASS  land  ${theme.padEnd(5)}  ${kind.padEnd(5)} ${min.toFixed(2).padStart(5)}:1  (need ${need})  ${fg} on hero ticket glass (${tint} ${ta} over scrim .55): ${what}`);
    };
    for (const fg of ["ink", "muted", "accent-ink"]) ticket("text", fg, "text");
    ticket("ui", "accent", "reached ticks, drift edge, drift pill border");
    ticket("ui", "input-border", "ticks not reached");
  }
}

// Sign-in and invitation (auth slice 4, Dec 12; approved mockup kadence-handoff/ui-directions/auth). The card and the
// ticket are glass over a photo with no scrim credit: bounded by white and black. Card: light surface .88, dark
// panel .93; ticket: .92 / .94 (globals.css ".auth" and "auth slice 3"). Warm palette. Alerts, fields and the
// primary button stack their own fill over the card.
{
  const css = readFileSync("app/globals.css", "utf8");
  const warm = readPalette(css, "warm");
  for (const [theme, tint, cardA, ticketA] of [["light", "surface", 0.88, 0.92], ["dark", "panel", 0.93, 0.94]] as const) {
    const p = warm[theme];
    const need = (k: string) => { if (!p[k]) throw new Error(`auth contrast: no warm ${theme} --${k}`); return p[k]; };
    const card = [WHITE, BLACK].map((b) => stack([{ ...need(tint), a: cardA }], b));
    const ticket = [WHITE, BLACK].map((b) => stack([{ ...need(tint), a: ticketA }], b));
    const on = (under: RGBA[], fill?: string, alpha = 1) => (fill ? under.map((u) => stack([{ ...need(fill), a: need(fill).a * alpha }], u)) : under);
    const add = (kind: "text" | "ui", fg: string, what: string, behind: RGBA[], fgAlpha = 1) => {
      const min = Math.min(...behind.map((c) => contrast(fgAlpha === 1 ? need(fg) : stack([{ ...need(fg), a: fgAlpha }], c), c)));
      const req = kind === "text" ? 4.5 : 3;
      if (min < req) failures++;
      rows.push(`${min >= req ? "PASS" : "FAIL"}  auth  ${theme.padEnd(5)}  ${kind.padEnd(5)} ${min.toFixed(2).padStart(5)}:1  (need ${req})  ${fg} on ${what}`);
    };
    const cardName = `card glass (${tint} ${cardA})`;
    for (const fg of ["ink", "muted", "accent-ink", "danger"]) add("text", fg, cardName, card);
    add("ui", "input-border", `${cardName}: field and quiet-button borders`, card);
    add("ui", "ink", `${cardName}: focused field border`, card);
    add("ui", "danger", `${cardName}: invalid field border`, card);
    const field = on(card, "field");
    add("text", "ink", `field over ${cardName}`, field);
    add("text", "accent-ink", `field over ${cardName} (Show/Hide)`, field);
    add("text", "accent-ink", `Show/Hide hover (accent-soft over the field)`, on(field, "accent-soft"));
    for (const [fg, bg] of [["danger", "danger-bg"], ["warning", "warning-bg"], ["success", "success-bg"]]) add("text", fg, `${bg} over ${cardName} (alert)`, on(card, bg));
    add("text", "on-accent", "primary button", on(card, "accent"));
    add("text", "on-accent", "primary button hover", on(card, "accent-hover"));
    // The busy/countdown button keeps full colour (the mockup's opacity .72 measured 3.40:1 light, 4.28:1 dark and
    // was removed on Dec 12): guard against a fade coming back.
    const busy = /\.auth \.a-btn-primary:is\(:disabled, \[aria-disabled="true"\]\) \{[^}]*opacity/.test(css);
    if (busy) failures++;
    rows.push(`${busy ? "FAIL" : "PASS"}  auth  ${theme.padEnd(5)}  text  (same as primary)  busy / countdown button has no opacity fade`);
    const ticketName = `ticket glass (${tint} ${ticketA})`;
    for (const fg of ["ink", "muted", "accent-ink", "danger"]) add("text", fg, ticketName, ticket);
    add("ui", "accent-ink", `${ticketName}: role pill border`, ticket);
    add("ui", "danger", `${ticketName}: expired pill border`, ticket);
    add("ui", "ink", `${ticketName}: days-left ticks (reached)`, ticket);
    add("ui", "input-border", `${ticketName}: days-left ticks (not reached), used pill border`, ticket);
  }
}

for (const r of rows) console.log(r);
for (const r of infos) console.log(r);
console.log(`\n${rows.length - failures} of ${rows.length} pairs pass${failures ? `, ${failures} FAIL` : ""}.`);
process.exitCode = failures === 0 ? 0 : 1;
