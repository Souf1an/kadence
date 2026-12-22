// Makes the PRODUCTION signing key, puts it on the clipboard for you to paste twice (Supabase, then Vercel),
// clears the clipboard, and checks that Supabase publishes it. The key is never printed and never written to
// a file. You run it yourself:
//   npx tsx scripts/prod/make-prod-key.ts
//   npx tsx scripts/prod/make-prod-key.ts --verify <key id>      only the check
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSigningKey, SIGNING_KEY_VARIABLE } from "../../lib/realtime-token";
import { askConnection, REHEARSE_FLAG, terminal } from "./core";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clipboard = (text: string) => {
  const r = spawnSync("clip", { input: text, timeout: 15_000 });
  if (r.status !== 0) throw new Error("could not use the clipboard");
};

/** The dev key's public point, to prove the new key is another one. Never printed. */
function devPoint(): string | null {
  const path = join(__dirname, "..", "..", ".env");
  const line = existsSync(path) ? new RegExp(`^${SIGNING_KEY_VARIABLE}='(.*)'$`, "m").exec(readFileSync(path, "utf8").replace(/\r/g, "")) : null;
  return line ? ((JSON.parse(line[1]) as { x?: string }).x ?? null) : null;
}

async function published(ref: string, kid: string): Promise<boolean> {
  for (let attempt = 1; attempt <= 10; attempt++) {
    const keys = await fetch(`https://${ref}.supabase.co/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(15_000) })
      .then((r) => r.json() as Promise<{ keys?: { kid?: string }[] }>)
      .catch(() => null);
    if (keys?.keys?.some((k) => k.kid === kid)) return true;
    if (attempt < 10) {
      console.log(`not in the public key list yet (try ${attempt} of 10); waiting 30 s`);
      await sleep(30_000);
    }
  }
  return false;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const rehearse = args.includes(REHEARSE_FLAG);
  const verifyAt = args.indexOf("--verify");
  const ask = terminal();
  const { ref } = await askConnection(ask, rehearse);
  let kid = verifyAt >= 0 ? (args[verifyAt + 1] ?? "") : "";
  if (verifyAt < 0) {
    kid = randomUUID();
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = JSON.stringify({ ...pair.privateKey.export({ format: "jwk" }), kid });
    if (!parseSigningKey(jwk)) throw new Error("the new key does not read back");
    if ((JSON.parse(jwk) as { x: string }).x === devPoint()) throw new Error("this equals the dev key; run again");
    console.log(`new key, different from the dev key. Its id (not secret): ${kid}`);
    const paste = async (where: string) => {
      for (;;) {
        clipboard(jwk);
        const answer = await ask.visible(`The key is on the clipboard. Paste it into ${where}, then press Enter (c + Enter copies it again): `);
        if (answer.toLowerCase() !== "c") return;
      }
    };
    try {
      await paste("SUPABASE (create standby key)");
      await paste("VERCEL (the variable's value)");
    } finally {
      clipboard("");
      console.log("clipboard cleared");
    }
  }
  if (await published(ref, kid)) {
    console.log(`PASS: Supabase publishes key ${kid}`);
    return 0;
  }
  console.log(`NOT PROVEN: key ${kid} is not in the public list. Check the standby key in Supabase, then: npx tsx scripts/prod/make-prod-key.ts --verify ${kid}`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(`STOPPED: ${error.message}`);
    process.exit(1);
  },
);
