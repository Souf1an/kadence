"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { removeMember, type RemoveMemberState } from "@/lib/team-members";
import { isolate } from "@/lib/bidi";

// "Remove" on the Team page, in two steps in the same card (no pop-up): the button opens a confirmation
// that names the person (name and email) with Remove / Cancel. The form is always in the HTML (hidden until
// opened), so the page stays a plain server-rendered form; the action re-checks everything on the server
// (lib/team-members.ts). On success the page revalidates and the row disappears.
const OWN_ERRORS = ["NOT_FOUND", "SELF", "OWNER"] as const;

export function RemoveMember({ slug, membershipId, name, email }: { slug: string; membershipId: string; name: string; email: string }) {
  const t = useTranslations("Team");
  const tErr = useTranslations("Errors");
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<RemoveMemberState, FormData>(removeMember.bind(null, slug, membershipId), null);
  const error = state?.ok === false ? state.error : null;
  const ownError = OWN_ERRORS.find((e) => e === error);

  return (
    <div className="mt-3">
      <button type="button" hidden={open} aria-expanded={open} className="btn btn-danger btn-sm" onClick={() => setOpen(true)}>
        {t("remove")}
      </button>
      <form action={action} hidden={!open} className="space-y-3">
        <p className="text-sm">{t("removeConfirm", { name: isolate(name), email: isolate(email) })}</p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className="btn btn-danger btn-sm">
            {pending ? t("removing") : t("remove")}
          </button>
          <button type="button" disabled={pending} className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>
            {t("removeCancel")}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {ownError ? t(`removeErrors.${ownError}`) : tErr(error as "SERVER_ERROR")}
          </p>
        )}
      </form>
    </div>
  );
}
