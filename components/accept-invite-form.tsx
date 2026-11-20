"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { acceptInvite } from "@/lib/accept-invite";
import { signIn } from "@/lib/auth-client";

export function AcceptInviteForm({ token, email }: { token: string; email: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);

    const form = new FormData(e.currentTarget);
    const result = await acceptInvite(token, form);

    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }

    const res = await signIn.email({
      email: result.email,
      password: String(form.get("password")),
    });

    router.push(res.error ? "/sign-in" : `/kitchen/${result.slug}`);
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-3">
      <input
        value={email}
        readOnly
        className="w-full rounded-md border bg-gray-100 px-3 py-2"
      />
      <input name="name" placeholder="Your name" required className="w-full rounded-md border px-3 py-2" />
      <input name="password" type="password" placeholder="Password (min 8)" required minLength={8} className="w-full rounded-md border px-3 py-2" />
      <input name="confirm" type="password" placeholder="Repeat password" required minLength={8} className="w-full rounded-md border px-3 py-2" />
      {error && <p className="text-red-600">{error}</p>}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? "Creating account…" : "Create account"}
      </button>
    </form>
  );
}