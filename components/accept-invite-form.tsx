"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { acceptInvite, type AcceptError } from "@/lib/accept-invite";
import { signIn } from "@/lib/auth-client";

export function AcceptInviteForm({ token, email }: { token: string; email: string }) {
  const t = useTranslations("Invite");
  const tErr = useTranslations("Errors");
  const router = useRouter();
  const [error, setError] = useState<AcceptError | null>(null);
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

  const field = "w-full rounded-md border px-3 py-2";

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-3">
      <input value={email} readOnly dir="ltr" className={`${field} bg-gray-100`} />
      <input name="name" placeholder={t("name")} required className={field} />
      <input name="password" type="password" placeholder={t("password")} required minLength={8} className={field} />
      <input name="confirm" type="password" placeholder={t("confirm")} required minLength={8} className={field} />
      {error && <p className="text-red-600">{tErr(error)}</p>}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}