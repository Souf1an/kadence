import { readFileSync } from "node:fs";

function flatten(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) =>
    typeof value === "object" && value !== null
      ? flatten(value as Record<string, unknown>, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );
}

const locales = ["en", "fr", "ar"];
const keys: Record<string, Set<string>> = {};
for (const l of locales) {
  keys[l] = new Set(flatten(JSON.parse(readFileSync(`messages/${l}.json`, "utf8"))));
}

let bad = false;
for (const l of locales) {
  for (const k of keys.en) if (!keys[l].has(k)) { console.error(`${l}: missing ${k}`); bad = true; }
  for (const k of keys[l]) if (!keys.en.has(k)) { console.error(`${l}: extra ${k}`); bad = true; }
}
if (bad) process.exit(1);
console.log("Messages OK");