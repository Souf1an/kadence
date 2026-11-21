"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "@/lib/auth-client";

export default function SignInPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = new FormData(e.currentTarget);

    const res = await signIn.email({
      email: form.get("email") as string,
      password: form.get("password") as string,
    });

    if (res.error) setError(res.error.message || "Sign-in failed.");
    else router.push("/kitchen");
  }

  return (
    <main className="mx-auto max-w-sm p-6">
      <h1 className="text-2xl font-bold">Staff sign-in</h1>
      {error && <p className="mt-3 text-red-600">{error}</p>}
      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <input name="email" type="email" placeholder="Email" required
          className="w-full rounded-md border px-3 py-2" />
        <input name="password" type="password" placeholder="Password" required
          className="w-full rounded-md border px-3 py-2" />
        <button type="submit" className="w-full rounded-md bg-black px-4 py-2 text-white">
          Sign in
        </button>
      </form>
    </main>
  );
}