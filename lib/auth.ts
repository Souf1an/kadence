import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "./prisma";
import { requireInProduction } from "./env";

// Better Auth reads BETTER_AUTH_URL and BETTER_AUTH_SECRET from the environment itself.
// A missing URL only logs a warning there (the origin is then taken from each request),
// so check both here and fail loudly in production.
requireInProduction("BETTER_AUTH_URL");
requireInProduction("BETTER_AUTH_SECRET");

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: { enabled: true},
  // On in production only (Better Auth default). Counters live in the "rateLimit" table
  // instead of memory, so they survive cold starts and are shared by all serverless
  // instances. Defaults kept: 100 per 10 s; sign-in 3 per 10 s. Expired rows are pruned
  // by Better Auth itself. Client IP: default x-forwarded-for (see DEPLOY.md section 11).
  rateLimit: { storage: "database", modelName: "rateLimit" },
});
