// Tokens for the kitchen board's PRIVATE realtime channel. SERVER ONLY.
// The signing key is SUPABASE_JWT_PRIVATE_KEY: a private ES256 JWK that is also imported into the Supabase
// project. Whoever holds it can sign a token for ANY role (service_role included), so it is never sent to a
// browser, never logged, never NEXT_PUBLIC_, and no error here carries any part of it.
// The tokens: role "anon" (what every visitor already has: no table, no function), one claim naming ONE
// restaurant, 10 minutes. The only thing the claim opens is the SELECT policy on realtime.messages for that
// restaurant's channel (migration private_kitchen_channel). Without the variable the app uses the public
// channel, as before.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readEnv } from "@/lib/env";

export const SIGNING_KEY_VARIABLE = "SUPABASE_JWT_PRIVATE_KEY";
export const TOKEN_TTL_SECONDS = 600;
export const TOKEN_ROLE = "anon";
export const RESTAURANT_CLAIM = "kadence_restaurant";

export type SigningKey = { key: KeyObject; kid: string };

/** The key from a JWK string; null for anything that is not a private P-256 key with a kid. */
export function parseSigningKey(raw: string | undefined): SigningKey | null {
  if (!raw) return null;
  try {
    const jwk = JSON.parse(raw) as { kty?: unknown; crv?: unknown; d?: unknown; kid?: unknown };
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.kid !== "string" || !jwk.kid) return null;
    return { key: createPrivateKey({ key: jwk as never, format: "jwk" }), kid: jwk.kid };
  } catch {
    return null; // the parser's own message can quote the input: it is dropped here
  }
}

let cached: { raw: string; value: SigningKey | null } | null = null;

/** The configured key, or null (missing, or unusable: said once in the log, without the value). */
export function signingKey(): SigningKey | null {
  const raw = readEnv(SIGNING_KEY_VARIABLE);
  if (!raw) return null;
  if (cached?.raw !== raw) {
    cached = { raw, value: parseSigningKey(raw) };
    if (!cached.value) console.error("SUPABASE_JWT_PRIVATE_KEY is set but is not a private ES256 JWK with a kid: the public channel is used");
  }
  return cached.value;
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function mintKitchenToken(signing: SigningKey, restaurantId: string, nowMs: number) {
  const iat = Math.floor(nowMs / 1000);
  const body = `${part({ alg: "ES256", kid: signing.kid, typ: "JWT" })}.${part({
    role: TOKEN_ROLE,
    [RESTAURANT_CLAIM]: restaurantId,
    iat,
    exp: iat + TOKEN_TTL_SECONDS,
  })}`;
  const signature = sign("sha256", Buffer.from(body), { key: signing.key, dsaEncoding: "ieee-p1363" });
  return { token: `${body}.${signature.toString("base64url")}`, expiresIn: TOKEN_TTL_SECONDS };
}
