// TEST TOOLING: the client addresses that test requests present in x-forwarded-for. All from TEST-NET-3
// (203.0.113.0/24, RFC 5737: documentation only, never routed). Since the demo write throttle (step 18,
// lib/demo-write-gate.ts) a demo action is keyed by an HMAC of the client address, so every test process
// presents ONE fixed default address (one client, 60 demo writes per minute); a test that needs more
// clients passes its own. Every address used is recorded so the cleanup (scripts/test-cleanup.ts) can
// delete those clients' throttle rows with proof.
import { randomInt } from "node:crypto";

export const usedTestIps = new Set<string>();
const DEFAULT_IP = `203.0.113.${randomInt(2, 254)}`;

/** The address a test request presents: the given one, or the process's default. Recorded. */
export function testIp(ip?: string): string {
  const v = ip ?? DEFAULT_IP;
  usedTestIps.add(v);
  return v;
}
