// Makes the signing key of the private kitchen channel and writes it straight into an env file, without
// ever printing it. DEV ONLY by default (.env); production gets its own key, made the same way into a
// throwaway file outside the repository (pass its path), then deleted.
//   npx tsx scripts/make-realtime-key.ts [path]
// Refuses to overwrite an existing key. Only the key id (not secret) is printed.
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parseSigningKey, SIGNING_KEY_VARIABLE } from "../lib/realtime-token";

const path = process.argv[2] ?? ".env";
const text = existsSync(path) ? readFileSync(path, "utf8") : "";
if (new RegExp(`^\\s*${SIGNING_KEY_VARIABLE}\\s*=`, "m").test(text)) {
  console.error(`STOP  ${SIGNING_KEY_VARIABLE} is already in ${path}; nothing changed.`);
  process.exit(1);
}
const kid = randomUUID();
const jwk = JSON.stringify({ ...generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid });
if (!parseSigningKey(jwk)) throw new Error("the new key does not read back");
appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${SIGNING_KEY_VARIABLE}='${jwk}'\n`);
console.log(`written to ${path} (value not shown); key id ${kid}`);
