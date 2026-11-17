import "dotenv/config";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";

async function main() {
  const email = process.env.STAFF_EMAIL;
  const password = process.env.STAFF_PASSWORD;
  if (!email || !password) throw new Error("Set STAFF_EMAIL and STAFF_PASSWORD first.");

  const res = await auth.api.signUpEmail({
    body: { name: "Chez Fatima Owner", email, password },
  });
  console.log("Created user:", res.user.id);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());