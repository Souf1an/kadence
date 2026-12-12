"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { signIn } from "@/lib/auth-client";
import { safeNext } from "@/lib/safe-next";
import { BrandLogo } from "@/components/brand-logo";
import { AuthField } from "@/components/auth/password-field";
import { AlertIcon, ClockIcon, Stamp } from "@/components/auth/auth-icons";

// Staff sign-in (auth slice 2, approved mockup). Better Auth's signIn.email, unchanged.
// - Failure: ONE generic message for every refusal (unknown email, wrong password, anything else), so the page
//   never says whether an account exists. Rate limit (HTTP 429, Better Auth: sign-in 3 per 10 s in production):
//   its own message, and the button counts down from X-Retry-After (10 s when the header can't be read).
// - Success: back to the invitation the visitor came from when ?next= is a valid invitation path
//   (lib/safe-next.ts, owner decision Dec 12), else the staff home (/kitchen). ?next is read from the address bar at
//   submit time, so the page stays prerendered (no useSearchParams).
// - No sign-up link (public sign-up is closed) and no reset link (password reset does not exist yet: the hint
//   says to ask the owner). A link to the live demo for visitors who landed here by mistake.
type Status = "idle" | "pending" | "wrong" | "limited";
const DEFAULT_WAIT = 10;

export function SignInForm() {
  const t = useTranslations("SignIn");
  const locale = useLocale();
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "pending" || wait > 0) return;
    const form = new FormData(e.currentTarget);
    setStatus("pending");
    let retryAfter = DEFAULT_WAIT;

    const res = await signIn.email(
      { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") },
      {
        onError(ctx) {
          const header = Number(ctx.response.headers.get("X-Retry-After"));
          if (Number.isFinite(header) && header > 0) retryAfter = Math.min(Math.ceil(header), 60);
        },
      },
    );

    if (res.error) {
      if (res.error.status === 429) {
        setStatus("limited");
        setWait(retryAfter);
      } else {
        setStatus("wrong");
      }
      return;
    }
    const next = safeNext(new URLSearchParams(window.location.search).get("next"));
    if (next) window.location.assign(next);
    else router.push("/kitchen");
  }

  const pending = status === "pending";
  return (
    <>
      <p className="a-brand">
        <BrandLogo size={32} />
        <span dir="ltr">Kadence</span>
      </p>
      <h1 className="a-h1">{t("title")}</h1>
      <p className="a-lead">{t("lead")}</p>
      <form onSubmit={handleSubmit} className="a-form" aria-busy={pending || undefined}>
        <AuthField id="email" label={t("email")} type="email" autoComplete="username" inputMode="email" ltr busy={pending} maxLength={254} />
        <AuthField id="password" label={t("password")} type="password" autoComplete="current-password" toggle ltr busy={pending} maxLength={128} />
        {status === "wrong" && (
          <p role="alert" className="a-alert a-alert-danger">
            <AlertIcon />
            <span>{t("wrong")}</span>
          </p>
        )}
        {status === "limited" && (
          <p role="alert" className="a-alert a-alert-warning">
            <ClockIcon />
            <span>{t("limited")}</span>
          </p>
        )}
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus; handleSubmit ignores it while busy. */}
        <button type="submit" className="a-btn a-btn-primary" aria-disabled={pending || wait > 0 || undefined}>
          <span>{wait > 0 ? t("retryIn", { seconds: wait }) : pending ? t("submitting") : t("submit")}</span>
          <Stamp busy={pending} />
        </button>
      </form>
      <div className="a-foot">
        <p>{t("forgot")}</p>
        <p>
          {t("demoQuestion")} <a href={`/${locale}#demo`}>{t("demoLink")}</a>
        </p>
      </div>
    </>
  );
}
