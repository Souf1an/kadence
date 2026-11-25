// The customer's free-text note on an order line (for example "no salt"). Pure: used by
// placeOrder on the server (the only place that decides) and by the cart to key its lines.
//
// The note is PLAIN TEXT: render it as a text node only, never as HTML. It is never logged.
// Characters that can disguise text on the kitchen screen are stripped:
// - bidi embeddings/overrides U+202A-U+202E and isolates U+2066-U+2069, plus the bidi marks
//   U+200E/U+200F (LRM/RLM) and U+061C (Arabic letter mark);
// - zero-width characters U+200B-U+200D, U+2060 (word joiner), U+FEFF, U+180E;
// - all control characters (C0, DEL, C1). Line breaks and tabs first become spaces.

export const MAX_NOTE = 200;
// Cheap guard before any processing: far longer input is rejected outright.
const MAX_RAW = 1000;

const INVISIBLE = /[‪-‮⁦-⁩​-‏؜⁠﻿᠎]/g;
const CONTROL = /\p{Cc}/gu;

export type NoteResult = { ok: true; note: string | null } | { ok: false; error: "NOTE_TOO_LONG" };

export function normalizeNote(input: unknown): NoteResult {
  if (input === undefined || input === null) return { ok: true, note: null };
  if (typeof input !== "string") return { ok: true, note: null };
  if (input.length > MAX_RAW) return { ok: false, error: "NOTE_TOO_LONG" };
  const note = input
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ") // newlines, tabs and runs of spaces -> one space
    .replace(CONTROL, "")
    .replace(/ {2,}/g, " ")
    .trim();
  // Counted in UTF-16 code units, like the textarea's maxLength.
  if (note.length > MAX_NOTE) return { ok: false, error: "NOTE_TOO_LONG" };
  return { ok: true, note: note || null };
}
