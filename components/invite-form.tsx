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
      <input
        name="email"
        type="email"
        required
        dir="ltr"
        placeholder={t("email")}
        className="w-full rounded-md border px-3 py-2"
      />
      <select name="role" className="w-full rounded-md border px-3 py-2">
        <option value="KITCHEN">{tRoles("KITCHEN")}</option>
        <option value="WAITER">{tRoles("WAITER")}</option>
      </select>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? t("creating") : t("createInvite")}
      </button>

      {state?.ok === false && <p className="text-red-600">{tErr(state.error)}</p>}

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