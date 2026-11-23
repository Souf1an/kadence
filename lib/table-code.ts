import { randomBytes } from "node:crypto";

// Random, unguessable per-table codes for customer URLs (/r/<slug>/t/<code>).
// The code is a capability: whoever has it can order for that table.

// 32 characters, without look-alikes (0/o, 1/l). Must stay exactly 32 so `& 31` is uniform.
export const ALPHABET = "23456789abcdefghijkmnpqrstuvwxyz";

const CODE_LENGTH = 10; // 10 × 5 bits = 50 random bits

export function generateTableCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  // A uniform byte's low 5 bits are uniform over 0-31: no modulo bias.
  for (const byte of bytes) code += ALPHABET[byte & 31];
  return code;
}

// Lenient format check (backfilled codes are 12 hex characters; new ones use ALPHABET).
// Use it to reject bad URL segments before any database call.
export function isValidTableCode(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{8,16}$/.test(value);
}
