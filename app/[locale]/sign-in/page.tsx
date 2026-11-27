"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { signIn } from "@/lib/auth-client";
import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeToggle } from "@/components/theme-toggle";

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
    <main className="mx-auto max-w-md px-4 py-8">
      <div className="mb-6 flex flex-nowrap items-center gap-2">
        <LanguageSwitcher />
        <ThemeToggle />
      </div>
      <div className="glass p-6">
        <h1 className="text-2xl font-bold">{t("title")}</h1>
        {failed && <p role="alert" className="alert alert-error mt-3">{t("failed")}</p>}
        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <input name="email" type="email" dir="ltr" placeholder={t("email")} aria-label={t("email")} required
            autoComplete="username" className="input" />
          <input name="password" type="password" dir="ltr" placeholder={t("password")} aria-label={t("password")} required
            autoComplete="current-password" className="input" />
          <button type="submit" disabled={pending} className="btn btn-primary w-full">
            {pending ? t("submitting") : t("submit")}
          </button>
        </form>
      </div>
    </main>
  );
}