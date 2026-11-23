import "dotenv/config";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";

// Creates a login account (no restaurant access; grant it with add-member.ts or
// bootstrap-restaurant.ts).
//   STAFF_NAME      required, display name shown in the app (1-80 characters)
//   STAFF_EMAIL     required
//   STAFF_PASSWORD  required (see DEPLOY.md for a hidden prompt)
async function main() {
  const name = (process.env.STAFF_NAME ?? "").trim();
  const email = process.env.STAFF_EMAIL;
  const password = process.env.STAFF_PASSWORD;
  if (!name) throw new Error("Set STAFF_NAME (the account's display name) first.");
  if (name.length > 80) throw new Error("STAFF_NAME must be at most 80 characters.");
  if (!email || !password) throw new Error("Set STAFF_EMAIL and STAFF_PASSWORD first.");

  const res = await auth.api.signUpEmail({
    body: { name, email, password },
  });
  console.log("Created user:", res.user.id);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
