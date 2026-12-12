"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { acceptInvite, type AcceptError } from "@/lib/accept-invite";
import { signIn } from "@/lib/auth-client";
import { BrandLogo } from "@/components/brand-logo";
import { AuthField } from "@/components/auth/password-field";
import { AlertIcon, CheckIcon, Stamp } from "@/components/auth/auth-icons";

// Create an account from a valid invitation (auth slice 3, approved mockup). The flow is unchanged: acceptInvite
// (server action: rules, atomic claim, account, membership), then signIn.email, then Service (/kitchen/{slug}).
// - The invited email is SHOWN, not submitted: the server always takes it from the invitation (security invariant).
// - Rules are stated before the fields and checked here first with the SAME limits as lib/accept-invite.ts (name
//   2-80, password 8-128, both passwords equal), so every problem shows at once under its field; the server
//   checks again and its answer lands under the matching field (or in one alert for the rest).
// - Success: the ticket goes, a short "You're in" card shows, then Service opens (a link too, in case).
// `ticket`: the invitation ticket, rendered by the server page and passed in, so it can be removed on success.
type Field = "name" | "password" | "confirm";
const FIELD_OF: Partial<Record<AcceptError, Field>> = { NAME_REQUIRED: "name", PASSWORD_LENGTH: "password", PASSWORD_MISMATCH: "confirm" };
const OPEN_AFTER_MS = 1400;

export function AcceptInviteForm({
  token,
  email,
  restaurant,
  role,
  ticket,
}: {
  token: string;
  email: string;
  restaurant: string;
  role: string;
  ticket: React.ReactNode;
}) {
  const t = useTranslations("Invite");
  const tErr = useTranslations("Errors");
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<{ href: string } | null>(null);

  const b = (chunks: React.ReactNode) => <strong>{chunks}</strong>;

  function focusFirst(found: Partial<Record<Field, string>>) {
    const first = (["name", "password", "confirm"] as const).find((f) => found[f]);
    if (first) form.current?.querySelector<HTMLInputElement>(`#${first}`)?.focus();
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const data = new FormData(e.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const password = String(data.get("password") ?? "");
    const confirm = String(data.get("confirm") ?? "");
    const found: Partial<Record<Field, string>> = {};
    if (name.length < 2 || name.length > 80) found.name = t("errName");
    if (password.length < 8 || password.length > 128) found.password = t("errLength");
    if (password !== confirm) found.confirm = t("errMismatch");
    setErrors(found);
    setAlert(null);
    if (Object.keys(found).length) return focusFirst(found);

    setPending(true);
    const result = await acceptInvite(token, data);
    if (!result.ok) {
      const field = FIELD_OF[result.error];
      const message = field === "name" ? t("errName") : field === "password" ? t("errLength") : field === "confirm" ? t("errMismatch") : tErr(result.error);
      if (field) {
        setErrors({ [field]: message });
        focusFirst({ [field]: message });
      } else setAlert(message);
      setPending(false);
      return;
    }

    const res = await signIn.email({ email: result.email, password });
    const href = res.error ? "/sign-in" : `/kitchen/${result.slug}`;
    setDone({ href });
    window.setTimeout(() => router.replace(href), OPEN_AFTER_MS);
  }

  if (done) {
    return (
      <section className="a-card l-glass" aria-labelledby="invite-done">
        <p className="a-brand">
          <BrandLogo size={32} />
          <span dir="ltr">Kadence</span>
        </p>
        <p className="a-alert a-alert-success" role="status" id="invite-done">
          <CheckIcon />
          <strong>{t("successTitle")}</strong>
        </p>
        <p className="a-lead a-lead-after">{t.rich("successLead", { restaurant, b })}</p>
        <div className="a-go" aria-hidden="true">
          <i />
        </div>
        <p className="a-foot a-foot-plain">
          <a href={done.href}>{t("successLink")}</a>
        </p>
      </section>
    );
  }

  return (
    <>
      {ticket}
      <section className="a-card l-glass" aria-labelledby="invite-title">
        <h1 className="a-h1" id="invite-title">
          {t("createTitle")}
        </h1>
        <p className="a-lead">{t.rich("createLead", { restaurant, role, b })}</p>
        <form ref={form} onSubmit={handleSubmit} className="a-form" noValidate aria-busy={pending || undefined}>
          <div className="a-email-show">
            <span>{t("emailLabel")}</span>
            <bdi dir="ltr">{email}</bdi>
          </div>
          <AuthField id="name" label={t("name")} autoComplete="name" rule={t("nameRule")} error={errors.name} busy={pending} maxLength={80} />
          <AuthField id="password" label={t("password")} type="password" autoComplete="new-password" rule={t("passwordRule")} error={errors.password} toggle ltr busy={pending} maxLength={128} />
          <AuthField id="confirm" label={t("confirm")} type="password" autoComplete="new-password" error={errors.confirm} ltr busy={pending} maxLength={128} />
          {alert && (
            <p role="alert" className="a-alert a-alert-danger">
              <AlertIcon />
              <span>{alert}</span>
            </p>
          )}
          {/* aria-disabled, not disabled: a disabled button drops keyboard focus; handleSubmit ignores it while busy. */}
          <button type="submit" className="a-btn a-btn-primary" aria-disabled={pending || undefined}>
            <span>{pending ? t("submitting") : t("submit")}</span>
            <Stamp busy={pending} />
          </button>
        </form>
      </section>
    </>
  );
}
