"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { createInvite, type InviteState } from "@/lib/invitations";

export function InviteForm({ slug }: { slug: string }) {
  const t = useTranslations("Team");
  const tRoles = useTranslations("Roles");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<InviteState, FormData>(
    createInvite.bind(null, slug),
    null,
  );

  return (
    <form action={action} className="space-y-3">
      {/* Visible labels. The email is the INVITEE's, so the browser must not fill the owner's own
          address (autocomplete off). */}
      <label className="block text-sm">
        {t("email")}
        <input
          name="email"
          type="email"
          required
          dir="ltr"
          autoComplete="off"
          className="input mt-1"
        />
      </label>
      <label className="block text-sm">
        {t("roleLabel")}
        <select name="role" className="input mt-1">
          <option value="KITCHEN">{tRoles("KITCHEN")}</option>
          <option value="WAITER">{tRoles("WAITER")}</option>
        </select>
      </label>
      <button
        type="submit"
        disabled={pending}
        className="btn btn-primary"
      >
        {pending ? t("creating") : t("createInvite")}
      </button>

      {state?.ok === false && <p role="alert" className="text-danger">{tErr(state.error)}</p>}

      {state?.ok && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm">
            {t.rich("inviteCreated", {
              email: state.email,
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </p>
          <input
            readOnly
            dir="ltr"
            aria-label={t("linkLabel")}
            value={state.link}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-md border px-2 py-1 text-sm"
          />
          <button
            type="button"
            className="rounded-md border px-3 py-1 text-sm"
            onClick={() => navigator.clipboard.writeText(state.link)}
          >
            {t("copy")}
          </button>
        </div>
      )}
    </form>
  );
}