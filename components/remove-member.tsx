"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { removeMember, type RemoveMemberState } from "@/lib/team-members";
import { isolate } from "@/lib/bidi";
import { ConfirmDialog } from "@/components/confirm-dialog";

// "Remove" on the Team page: the button opens the confirmation pop-up (components/confirm-dialog.tsx) that
// names the person (name and email, each isolated for right-to-left text). The action re-checks everything
// on the server (lib/team-members.ts); a refusal shows inside the pop-up. On success the page revalidates
// and the row disappears.
const OWN_ERRORS = ["NOT_FOUND", "SELF", "OWNER"] as const;

export function RemoveMember({ slug, membershipId, name, email }: { slug: string; membershipId: string; name: string; email: string }) {
  const t = useTranslations("Team");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<RemoveMemberState, FormData>(removeMember.bind(null, slug, membershipId), null);
  const error = state?.ok === false ? state.error : null;
  const ownError = OWN_ERRORS.find((e) => e === error);

  return (
    <div className="mt-3">
      <ConfirmDialog
        openLabel={t("remove")}
        title={t("removeTitle")}
        message={t("removeConfirm", { name: isolate(name), email: isolate(email) })}
        cancelLabel={t("removeCancel")}
        confirmLabel={t("remove")}
        workingLabel={t("removing")}
        action={action}
        pending={pending}
        error={error ? (ownError ? t(`removeErrors.${ownError}`) : tErr(error as "SERVER_ERROR")) : null}
        done={state?.ok === true}
      />
    </div>
  );
}
