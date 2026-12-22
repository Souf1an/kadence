// Before `git push`: everything committed, no secret in the new commits, and a Vercel build that cannot
// touch the database. Local only: no connection, no prompt.
//   npx tsx scripts/prod/check-before-push.ts
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

export const SECRET_PATTERNS: [string, RegExp][] = [
  ["Supabase secret key", /sb_secret_[A-Za-z0-9_-]{10,}/],
  ["signed token", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["private key (JWK)", /"d"\s*:\s*"[A-Za-z0-9_-]{30,}"/],
  ["private key (PEM)", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["database password", /postgres(ql)?:\/\/[^:\s"'<]+:[^@\s"'<>[\]$…]+@[^\s"']*supabase\.co/],
];

let bad = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
};

const commits = git("log", "--oneline", "origin/main..HEAD");
console.log(`commits that will be pushed:\n${commits || "(none)"}\n`);
check("everything is committed", git("status", "--porcelain") === "");
check("on branch main", git("rev-parse", "--abbrev-ref", "HEAD") === "main");
const envFiles = git("log", "--all", "--diff-filter=A", "--name-only", "--format=").split("\n").filter((f) => /(^|\/)\.env/.test(f) && !f.endsWith(".env.example"));
check("no .env file in the history", envFiles.length === 0, envFiles.join(", "));
const added = git("log", "-p", "--format=", "origin/main..HEAD").split("\n").filter((l) => l.startsWith("+")).join("\n");
const found = SECRET_PATTERNS.filter(([, pattern]) => pattern.test(added)).map(([name]) => name);
check("no secret in the new lines", found.length === 0, found.join(", "));
const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
const vercel = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8")) as { buildCommand?: string; installCommand?: string };
check("the build is 'next build' and install only generates the client", scripts.build === "next build" && scripts.postinstall === "prisma generate" && !scripts["vercel-build"] && !scripts.prebuild && !scripts.postbuild && !vercel.buildCommand && !vercel.installCommand);
check("migration 2 is not in prisma/migrations yet", existsSync(join(ROOT, "prisma/pending/kitchen_ping_private_only.sql")));
console.log(bad ? `\nDO NOT PUSH: ${bad} check(s) failed.` : "\nALL PASSED: safe to push.");
process.exit(bad ? 1 : 0);
