// Demo mode (step 17a): constants for the seeded demo restaurant. Plain module (no "use server").
//
// The demo credentials will be PUBLIC (a landing page will offer one-click demo sign-in), so the
// demo accounts must stay harmless outside the demo restaurant: they are members of it only,
// some actions are refused there (DEMO_RESTRICTED), invitations to or by demo emails are refused,
// and the whole restaurant is reset daily (lib/demo-seed.ts). Never use a real person's account.
import { ALPHABET, isValidTableCode } from "@/lib/table-code";

export const DEMO_EMAIL_DOMAIN = "@demo.invalid"; // .invalid never receives mail (RFC 2606)

export type DemoConfig = {
  slug: string;
  name: string;
  currency: string;
  emails: { owner: string; kitchen: string; waiter: string };
  table1Code: string;
  tableCount: number;
};

export const DEMO_CONFIG: DemoConfig = {
  slug: "demo",
  name: "Café Atlas",
  currency: "MAD",
  emails: {
    owner: `owner${DEMO_EMAIL_DOMAIN}`,
    kitchen: `kitchen${DEMO_EMAIL_DOMAIN}`,
    waiter: `waiter${DEMO_EMAIL_DOMAIN}`,
  },
  // Fixed so the landing page can link to table 1. It passes isValidTableCode, and the generator
  // can never produce it: "o", "l" and "1" are not in ALPHABET (no look-alikes).
  table1Code: "demotable1",
  tableCount: 8, // tables 2..8 get random codes from generateTableCode
};

export const DEMO_NAMES = { owner: "Demo Owner", kitchen: "Demo Kitchen", waiter: "Demo Waiter" } as const;

/**
 * The demo reset's advisory-lock key (lib/demo-seed.ts takes pg_try_advisory_xact_lock(hashtext(key))).
 * The demo-write pre-check (lib/demo-write-gate.ts) READS pg_locks for the same key: one function, so the
 * two can never drift apart.
 */
export function demoResetLockKey(slug: string): string {
  return `kadence:demo-reset:${slug}`;
}

export function isDemoEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
}

// True when the generator (lib/table-code.ts) could ever produce this code.
export function generatorCanProduce(code: string): boolean {
  return code.length === 10 && [...code].every((ch) => ALPHABET.includes(ch));
}

export function assertDemoTableCode(code: string) {
  if (!isValidTableCode(code)) throw new Error("demo table-1 code is not a valid table code");
  if (generatorCanProduce(code)) throw new Error("demo table-1 code could collide with a generated code");
}

// Better Auth accepts 8..128 characters; the demo requires at least 16.
export function demoPassword(): string {
  const value = process.env.DEMO_PASSWORD;
  if (!value || value.length < 16) {
    throw new Error("DEMO_PASSWORD is missing or shorter than 16 characters (required for the demo seed and the demo-reset route)");
  }
  if (value.length > 128) throw new Error("DEMO_PASSWORD is longer than 128 characters (Better Auth's limit)");
  return value;
}

export function withOverrides(override?: Partial<DemoConfig>): DemoConfig {
  const config = { ...DEMO_CONFIG, ...override, emails: { ...DEMO_CONFIG.emails, ...override?.emails } };
  assertDemoTableCode(config.table1Code);
  for (const e of Object.values(config.emails)) {
    if (!isDemoEmail(e)) throw new Error("demo emails must end in @demo.invalid");
  }
  return config;
}
