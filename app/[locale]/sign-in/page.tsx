"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { signIn } from "@/lib/auth-client";
import { LanguageSwitcher } from "@/components/language-switcher";

export default function SignInPage() {
  const t = useTranslations("SignIn");
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFailed(false);
    setPending(true);
    const form = new FormData(e.currentTarget);

    const res = await signIn.email({
      email: form.get("email") as string,
      password: form.get("password") as string,
    });

    if (res.error) {
      setFailed(true);
      setPending(false);
    } else {
      router.push("/kitchen");
    }
  }

  return (
    <main className="mx-auto max-w-sm p-6">
      <div className="mb-6">
        <LanguageSwitcher />
      </div>
      <h1 className="text-2xl font-bold">{t("title")}</h1>
      {failed && <p className="mt-3 text-red-600">{t("failed")}</p>}
      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <input name="email" type="email" dir="ltr" placeholder={t("email")} required
          className="w-full rounded-md border px-3 py-2" />
        <input name="password" type="password" dir="ltr" placeholder={t("password")} required
          className="w-full rounded-md border px-3 py-2" />
        <button type="submit" disabled={pending}
          className="w-full rounded-md bg-black px-4 py-2 text-white disabled:opacity-50">
          {pending ? t("submitting") : t("submit")}
        </button>
      </form>
    </main>
  );
}