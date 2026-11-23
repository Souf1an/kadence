// Server-side environment access. In production a missing variable is a deployment
// mistake, so fail loudly instead of silently falling back to localhost or a default.
// Local development keeps its existing fallbacks.

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

// Returns the value, or undefined in development. Throws in production if missing.
export function requireInProduction(name: string): string | undefined {
  const value = readEnv(name);
  if (!value && isProduction()) {
    throw new Error(
      `Missing environment variable ${name}. It is required in production (see .env.example and DEPLOY.md).`,
    );
  }
  return value;
}
