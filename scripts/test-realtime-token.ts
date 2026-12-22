// The private kitchen channel's token (lib/realtime-token.ts). No database, no network; throwaway keys.
//   npx tsx scripts/test-realtime-token.ts
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mintKitchenToken, parseSigningKey, RESTAURANT_CLAIM, TOKEN_TTL_SECONDS } from "../lib/realtime-token";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const jwkOf = (namedCurve: "P-256" | "P-384") => generateKeyPairSync("ec", { namedCurve }).privateKey.export({ format: "jwk" });
const jwk = { ...jwkOf("P-256"), kid: "test-kid" };
const signing = parseSigningKey(JSON.stringify(jwk));
check("a private P-256 JWK with a kid is accepted", signing?.kid === "test-kid");

const { d, ...publicOnly } = jwk;
const bad: [string, string | undefined][] = [
  ["unset", undefined], ["empty", ""], ["not JSON", `nope ${d}`], ["public key only", JSON.stringify(publicOnly)],
  ["no kid", JSON.stringify({ ...jwk, kid: "" })], ["another curve", JSON.stringify({ ...jwkOf("P-384"), kid: "k" })],
  ["a shared secret", JSON.stringify({ kty: "oct", k: "c2VjcmV0", kid: "k" })],
];
for (const [name, raw] of bad) check(`refused: ${name}`, parseSigningKey(raw) === null);

const now = 1_800_000_000_000;
const { token, expiresIn } = mintKitchenToken(signing!, "rest-a", now);
const [h, p, s] = token.split(".");
const read = (x: string) => JSON.parse(Buffer.from(x, "base64url").toString("utf8")) as Record<string, unknown>;
check("signature verifies with the matching public key",
  verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: publicOnly as never, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
check("header: ES256, the key id, JWT", JSON.stringify(read(h)) === '{"alg":"ES256","kid":"test-kid","typ":"JWT"}', JSON.stringify(read(h)));
const claims = read(p);
check("claims are exactly: role, the restaurant, iat, exp", Object.keys(claims).sort().join() === ["exp", "iat", RESTAURANT_CLAIM, "role"].sort().join(), Object.keys(claims).join());
check("role is anon (never authenticated or service_role)", claims.role === "anon", String(claims.role));
check("the claim names the restaurant given", claims[RESTAURANT_CLAIM] === "rest-a");
check("lives exactly 10 minutes", TOKEN_TTL_SECONDS === 600 && expiresIn === 600 && (claims.exp as number) - (claims.iat as number) === 600 && claims.iat === now / 1000);
check("the token holds nothing of the private key", !token.includes(d!));

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
